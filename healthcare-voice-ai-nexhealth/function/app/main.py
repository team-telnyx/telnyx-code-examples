from datetime import date, timedelta
from datetime import datetime, timezone
from difflib import SequenceMatcher
import json
import os
import sqlite3
import re
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel, Field

from .config import get_settings
from .nexhealth import NexHealthClient, NexHealthError
from .telnyx import TelnyxClient, TelnyxError

app = FastAPI(title="Telnyx + NexHealth healthcare webinar demo")
ACTIVITY: list[dict[str, str]] = []
DEMO_STATE: dict[str, Any] = {"appointment": None, "patient": None}
MESSAGES: list[dict[str, str]] = []


def _db_path() -> str:
    path = get_settings().demo_db_path
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    return path


def _db() -> sqlite3.Connection:
    connection = sqlite3.connect(_db_path())
    connection.row_factory = sqlite3.Row
    connection.execute("CREATE TABLE IF NOT EXISTS demo_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    connection.execute("CREATE TABLE IF NOT EXISTS demo_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)")
    connection.execute("CREATE TABLE IF NOT EXISTS demo_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)")
    return connection


def _load_persisted_state() -> None:
    global ACTIVITY, DEMO_STATE, MESSAGES
    with _db() as connection:
        state = connection.execute("SELECT value FROM demo_kv WHERE key='state'").fetchone()
        if state:
            DEMO_STATE = json.loads(state["value"])
        ACTIVITY = [json.loads(row["value"]) for row in connection.execute("SELECT value FROM demo_activity ORDER BY id DESC LIMIT 30")]
        MESSAGES = [json.loads(row["value"]) for row in connection.execute("SELECT value FROM demo_messages ORDER BY id DESC LIMIT 50")]
    MESSAGES.reverse()


def _save_state() -> None:
    with _db() as connection:
        connection.execute("INSERT INTO demo_kv(key,value) VALUES('state',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (json.dumps(DEMO_STATE),))


def append_message(message: dict[str, Any]) -> None:
    MESSAGES.append(message)
    del MESSAGES[:-50]
    with _db() as connection:
        connection.execute("INSERT INTO demo_messages(value) VALUES(?)", (json.dumps(message),))
        connection.execute("DELETE FROM demo_messages WHERE id NOT IN (SELECT id FROM demo_messages ORDER BY id DESC LIMIT 50)")


def _redact_for_display(value: Any) -> Any:
    if isinstance(value, dict):
        hidden = {"email", "phone_number", "date_of_birth", "dob"}
        return {key: "[redacted for demo display]" if key.lower() in hidden else _redact_for_display(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_redact_for_display(item) for item in value]
    return value


def message_escalation_reason(text: str) -> str | None:
    normalized = text.lower()
    categories = (
        ("provider or nurse request", ("specific nurse", "request a nurse", "specific doctor", "request a doctor", "see someone", "nurse call")),
        ("clinical question", ("symptom", "medication", "side effect", "pain", "medical question", "should i stop", "should i take")),
        ("insurance or billing verification", ("insurance cover", "insurance coverage", "copay", "co-pay", "billing", "prior authorization", "claim")),
        ("accessibility or special accommodation", ("wheelchair", "interpreter", "accommodation", "accessibility", "translation", "special arrangement")),
        ("records, referral, or forms", ("medical records", "send my records", "referral", "referral form", "paperwork", "form")),
        ("appointment exception or change", ("reschedule", "cancel my appointment", "change my appointment", "make an exception", "urgent", "complaint")),
        ("individualized preparation", ("what do i personally need", "specific instructions", "before my procedure", "confirm with the nurse", "confirm my instructions")),
        ("human request", ("talk to a person", "speak to someone", "human", "front desk", "call me")),
    )
    for reason, phrases in categories:
        if any(phrase in normalized for phrase in phrases):
            return reason
    return None


def save_proof(kind: str, endpoint: str, result: dict[str, Any], status: str = "success") -> None:
    proof = DEMO_STATE.setdefault("nexhealth_proof", [])
    proof.insert(0, {
        "kind": kind,
        "endpoint": endpoint,
        "status": status,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "response": _redact_for_display(result),
    })
    del proof[10:]
    _save_state()


_load_persisted_state()


def normalize_phone_number(value: str | None) -> str | None:
    if not value:
        return None
    if value.startswith("+"):
        return value
    digits = re.sub(r"\D", "", value)
    if len(digits) == 10:
        return f"+1{digits}"
    return f"+{digits}" if digits else None


def format_appointment_time(value: str) -> str:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        day = parsed.day
        suffix = "th" if 10 <= day % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(day % 10, "th")
        offset = parsed.utcoffset()
        zone = "ET" if offset in (timedelta(hours=-5), timedelta(hours=-4)) else "PT" if offset in (timedelta(hours=-8), timedelta(hours=-7)) else "local time"
        return f"{parsed.strftime('%B')} {day}{suffix} at {parsed.strftime('%-I:%M %p')} {zone}"
    except (TypeError, ValueError):
        return value


def save_messages() -> None:
    with _db() as connection:
        connection.execute("DELETE FROM demo_messages")
        connection.executemany("INSERT INTO demo_messages(value) VALUES(?)", [(json.dumps(message),) for message in MESSAGES[-50:]])


def resolve_pending_escalations() -> None:
    changed = False
    for message in MESSAGES:
        if message.get("direction") == "inbound" and message.get("needs_human") and not message.get("resolved"):
            message["resolved"] = True
            changed = True
    if changed:
        save_messages()


def record_activity(source: str, action: str, detail: str, status: str = "complete") -> None:
    event = {
            "time": datetime.now(timezone.utc).isoformat(),
            "source": source,
            "action": action,
            "detail": detail,
            "status": status,
        }
    ACTIVITY.insert(0, event)
    del ACTIVITY[30:]
    with _db() as connection:
        connection.execute("INSERT INTO demo_activity(value) VALUES(?)", (json.dumps(event),))
        connection.execute("DELETE FROM demo_activity WHERE id NOT IN (SELECT id FROM demo_activity ORDER BY id DESC LIMIT 30)")


class SlotRequest(BaseModel):
    start_date: date = Field(default_factory=lambda: date.today() + timedelta(days=1))
    days: int = Field(default=7, ge=1, le=14)


class PatientLookupRequest(BaseModel):
    name: str | None = None
    phone_number: str | None = None
    date_of_birth: str | None = None


class AppointmentRequest(BaseModel):
    patient_id: int
    provider_id: int
    operatory_id: int | None = None
    appointment_type_id: int
    start_time: str
    end_time: str
    patient_name: str | None = None
    patient_phone: str | None = None
    note: str = "booked by the telnyx voice assistant"


class FrontDeskMessage(BaseModel):
    to_number: str | None = None
    patient_name: str
    appointment_time: str
    summary: str = ""
    message: str | None = None


class VoicePatientLookup(BaseModel):
    name: str | None = None
    phone_number: str | None = None
    date_of_birth: str | None = None


class VoiceSlotsRequest(BaseModel):
    start_date: date | None = None
    days: int = Field(default=7, ge=1, le=14)


class VoiceBookRequest(BaseModel):
    patient_id: int
    patient_name: str
    provider_id: int
    operatory_id: int | None = None
    appointment_type_id: int
    start_time: str
    end_time: str
    patient_phone: str | None = None
    note: str = "booked by the telnyx voice assistant"


class VoiceNewPatientRequest(BaseModel):
    first_name: str
    last_name: str
    email: str
    phone_number: str
    date_of_birth: str
    gender: str | None = None


def _check_voice_tool_secret(secret: str | None) -> None:
    configured = get_settings().demo_tool_secret
    if configured and secret != configured:
        raise HTTPException(status_code=401, detail="invalid demo tool secret")


def _check_reset_secret(secret: str | None) -> None:
    configured = get_settings().demo_reset_secret
    if not configured or secret != configured:
        raise HTTPException(status_code=401, detail="invalid demo reset secret")


def _nexhealth_settings():
    settings = get_settings()
    if not all(
        [
            settings.nexhealth_api_key,
            settings.nexhealth_subdomain,
            settings.nexhealth_location_id,
        ]
    ):
        raise HTTPException(status_code=503, detail="nexhealth sandbox configuration is incomplete")
    return settings


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/voice/texml")
def voice_texml() -> Response:
    """Public TeXML bridge used by the assigned Telnyx voice application."""
    assistant_id = get_settings().telnyx_assistant_id
    if not assistant_id:
        raise HTTPException(status_code=503, detail="telnyx assistant is not configured")
    xml = f'<?xml version="1.0" encoding="UTF-8"?><Response><Connect><AIAssistant id="{assistant_id}"></AIAssistant></Connect></Response>'
    return Response(content=xml, media_type="application/xml")


@app.get("/api/demo/activity")
def activity() -> dict[str, Any]:
    return {"data": ACTIVITY}


@app.get("/api/demo/state")
def demo_state() -> dict[str, Any]:
    return {"data": DEMO_STATE}


@app.get("/api/demo/nexhealth-proof")
def nexhealth_proof() -> dict[str, Any]:
    """Return the latest real NexHealth responses for webinar verification."""
    proof = DEMO_STATE.get("nexhealth_proof", [])
    return {"data": [{**item, "response": _redact_for_display(item.get("response", {}))} for item in proof]}


@app.post("/api/demo/reset")
def reset_demo(x_demo_reset_secret: str | None = Header(default=None)) -> dict[str, str]:
    """Clear presentation state without deleting anything in NexHealth."""
    _check_reset_secret(x_demo_reset_secret)
    ACTIVITY.clear()
    MESSAGES.clear()
    DEMO_STATE.clear()
    DEMO_STATE.update({"appointment": None, "patient": None})
    with _db() as connection:
        connection.execute("DELETE FROM demo_activity")
        connection.execute("DELETE FROM demo_messages")
        connection.execute("DELETE FROM demo_kv")
    _save_state()
    return {"status": "reset", "scope": "dashboard presentation state only"}


@app.get("/api/demo/messages")
def demo_messages() -> dict[str, Any]:
    return {"data": MESSAGES}


@app.post("/api/telnyx/webhook")
def telnyx_webhook(payload: dict[str, Any]) -> dict[str, bool]:
    """Receive inbound Telnyx SMS and add it to the front-desk thread."""
    data = payload.get("data", {})
    if data.get("event_type") != "message.received":
        return {"ok": True}
    message = data.get("payload", {})
    sender = (message.get("from") or {}).get("phone_number", "patient")
    text = message.get("text", "")
    if text:
        escalation_reason = message_escalation_reason(text)
        append_message(
            {
                "direction": "inbound",
                "sender": sender,
                "text": text,
                "time": datetime.now(timezone.utc).isoformat(),
                "needs_human": bool(escalation_reason),
                "escalation_reason": escalation_reason,
            }
        )
        record_activity("Telnyx", "patient SMS received", "incoming reply added to the front-desk conversation")
        if escalation_reason:
            record_activity("Telnyx", "human escalation required", f"{escalation_reason} · patient message needs front-desk attention", status="attention")
    return {"ok": True}


@app.get("/", response_class=HTMLResponse)
def front_desk_screen() -> str:
    return """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Northstar front desk</title>
<style>
:root{color-scheme:light;--ink:#17212b;--muted:#687584;--line:#dfe5eb;--navy:#102331;--teal:#19b394;--bg:#f4f7f8;--card:#fff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,sans-serif}
.shell{max-width:1180px;margin:0 auto;padding:22px 24px 64px}.topbar{display:flex;align-items:center;justify-content:space-between;margin-bottom:26px;padding-bottom:18px;border-bottom:1px solid var(--line)}.brand{display:flex;gap:12px;align-items:center;font-weight:750;letter-spacing:-.02em}.mark{width:38px;height:38px;border-radius:12px;background:var(--navy);display:grid;place-items:center;color:#fff;font-weight:800}.clinic{color:var(--muted);font-size:13px}.nav{display:flex;gap:8px;margin-left:auto;margin-right:24px}.nav span{padding:7px 10px;border-radius:8px;color:var(--muted);font-size:12px}.nav span.active{background:#eaf8f5;color:#087b68;font-weight:750}.pill{display:flex;align-items:center;gap:7px;color:#087b68;background:#e3faf4;border:1px solid #c6f1e7;border-radius:999px;padding:7px 12px;font-size:13px;font-weight:650}.dot{width:7px;height:7px;border-radius:50%;background:var(--teal)}
.hero{max-width:760px;margin-bottom:28px}.eyebrow{text-transform:uppercase;letter-spacing:.12em;font-size:11px;font-weight:800;color:#128c79}.hero h1{font-size:clamp(30px,5vw,48px);line-height:1.08;letter-spacing:-.055em;margin:8px 0 12px}.hero p{font-size:17px;color:var(--muted);margin:0}.hero-meta{display:flex;gap:8px;flex-wrap:wrap;margin-top:18px}.meta-chip{background:#fff;border:1px solid var(--line);border-radius:999px;color:var(--muted);font-size:12px;padding:6px 10px}.meta-chip strong{color:var(--ink)}
.grid{display:grid;grid-template-columns:1.05fr .95fr;gap:20px}.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:24px;box-shadow:0 12px 32px #17212b0b}.card h2{font-size:18px;letter-spacing:-.02em;margin:0 0 4px}.card-intro{color:var(--muted);font-size:13px;margin:0 0 22px}.field{margin-top:17px}.field label{display:block;font-size:12px;font-weight:750;color:#40505f;margin-bottom:7px}.field input,.field select,.field textarea{width:100%;border:1px solid #cfd8df;border-radius:10px;background:#fff;color:var(--ink);padding:11px 12px;font:inherit;outline:none;transition:border-color .15s,box-shadow .15s}.field input:focus,.field select:focus,.field textarea:focus{border-color:#12a890;box-shadow:0 0 0 3px #12a89020}.field textarea{resize:vertical;min-height:128px}.select-wrap{position:relative}.select-wrap:after{content:'⌄';position:absolute;right:13px;top:9px;color:var(--muted);pointer-events:none}.select-wrap select{appearance:none;padding-right:34px}
.summary{background:#f7fafb;border:1px solid #e5ecef;border-radius:13px;padding:16px;margin-top:20px}.summary-row{display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid #e5ecef;font-size:13px}.summary-row:last-child{border-bottom:0}.summary-label{color:var(--muted)}.summary-value{font-weight:700;text-align:right}.action{width:100%;margin-top:20px;background:var(--navy);border:0;border-radius:10px;color:#fff;padding:13px 16px;font:inherit;font-weight:750;cursor:pointer;transition:transform .15s,background .15s}.action:hover{background:#1a3547;transform:translateY(-1px)}.action:disabled{opacity:.55;cursor:wait;transform:none}.status{min-height:24px;margin-top:14px;font-size:13px;color:var(--muted)}.status.success{color:#087b68}.status.error{color:#b42318}
.steps{display:grid;gap:16px;margin-top:24px}.step{display:flex;gap:13px;align-items:flex-start}.step-num{flex:0 0 28px;height:28px;border-radius:50%;display:grid;place-items:center;background:#e3faf4;color:#087b68;font-size:12px;font-weight:800}.step strong{display:block;font-size:14px}.step span{display:block;color:var(--muted);font-size:13px;margin-top:2px}.thread-head{display:flex;align-items:center;justify-content:space-between;padding-bottom:12px;border-bottom:1px solid #e5ecef}.thread-head strong{font-size:14px}.thread-head span{display:block;color:var(--muted);font-size:11px;margin-top:2px}.thread-status{display:flex;align-items:center;gap:6px;color:#087b68;font-size:11px;font-weight:750}.thread{display:grid;gap:10px;background:#f7fafb;border:1px solid #e5ecef;border-radius:13px;padding:14px;max-height:300px;overflow:auto;margin:16px 0 18px}.bubble{max-width:86%;padding:10px 12px;border-radius:15px;font-size:13px;box-shadow:0 2px 7px #17212b08}.bubble.patient{justify-self:start;background:#fff;border:1px solid #e0e7eb;border-bottom-left-radius:5px}.bubble.front-desk{justify-self:end;background:#102331;color:#fff;border-bottom-right-radius:5px}.bubble small{display:block;opacity:.65;font-size:10px;margin-bottom:3px}.empty-thread{color:var(--muted);font-size:12px;text-align:center;padding:22px 8px}.footnote{color:var(--muted);font-size:12px;margin-top:22px}.wide{grid-column:1/-1}.record-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:18px}.record-item{background:#f7fafb;border:1px solid #e5ecef;border-radius:11px;padding:12px}.record-item small{display:block;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.08em}.record-item strong{display:block;margin-top:4px}.activity-list{display:grid;gap:9px;margin-top:18px}.activity-row{display:flex;gap:12px;align-items:flex-start;padding:11px 0;border-top:1px solid #edf1f3}.activity-icon{width:28px;height:28px;border-radius:9px;background:#e7f0f5;color:#1d607b;display:grid;place-items:center;font-size:12px;font-weight:800}.activity-row strong{font-size:13px}.activity-row span{display:block;color:var(--muted);font-size:12px}.activity-time{margin-left:auto;white-space:nowrap;color:#87939e;font-size:11px}
.trace-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:18px}.trace-step{border:1px solid #e5ecef;border-radius:13px;padding:15px;background:#fbfcfc}.trace-step.complete{background:#f1fbf8;border-color:#c9eee5}.trace-step .trace-icon{font-size:18px;color:#9aa7b1}.trace-step.complete .trace-icon{color:#0b9b82}.trace-step small{display:block;margin-top:11px;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.08em}.trace-step strong{display:block;margin-top:4px;font-size:13px}.trace-step span{display:block;margin-top:5px;color:var(--muted);font-size:11px;line-height:1.4}.proof-list{display:grid;gap:12px;margin-top:18px}.proof-item{border:1px solid #e5ecef;border-radius:13px;padding:14px;background:#fbfcfc}.proof-meta{display:flex;justify-content:space-between;gap:12px;color:var(--muted);font-size:11px}.proof-item strong{font-size:13px}.proof-json{margin:10px 0 0;max-height:180px;overflow:auto;background:#17212b;color:#d9f7ef;border-radius:9px;padding:12px;font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap}.escalation-banner{display:none;background:#fff1f1;border:1px solid #e8a3a3;color:#a32020;border-radius:12px;padding:12px 14px;margin:0 0 16px;font-size:13px}.escalation-banner.visible{display:flex;align-items:center;gap:9px}.escalation-banner.resolved{display:flex;background:#effaf5;border-color:#b9e6d6;color:#087b68}.escalation-dot{width:8px;height:8px;border-radius:50%;background:#d93636;flex:0 0 auto}.escalation-banner.resolved .escalation-dot{background:#19b394}
/* full-width dashboard layout */
.shell{width:100%;max-width:none;margin:0;padding:24px clamp(24px,5vw,76px) 64px}.grid{grid-template-columns:minmax(360px,.85fr) minmax(480px,1.15fr);gap:24px;width:100%}.card{padding:28px}
@media(max-width:900px){.grid{grid-template-columns:1fr}.nav{display:none}.trace-grid{grid-template-columns:repeat(2,1fr)}}
@media(max-width:760px){.shell{padding:20px 15px 40px}.topbar{margin-bottom:32px}.pill{font-size:0;padding:9px}.pill .dot{margin:0}.grid{grid-template-columns:1fr}.record-grid{grid-template-columns:repeat(2,1fr)}.hero h1{font-size:38px}}
</style></head>
<body><div class="shell"><header class="topbar"><div class="brand"><div class="mark">N</div><div>Northstar <div class="clinic">clinic front desk</div></div></div><nav class="nav"><span class="active">inbox</span><span>appointments</span><span>patients</span></nav><div class="pill"><span class="dot"></span> sandbox connected</div></header>
<section class="hero"><div class="eyebrow">patient access workspace</div><h1>Patient messaging inbox</h1><p>Watch the phone booking become a live front-desk conversation. Replies from the patient’s phone appear here automatically.</p><div class="hero-meta"><span class="meta-chip">channel <strong>sms</strong></span><span class="meta-chip">booking source <strong>voice call</strong></span><span class="meta-chip">record source <strong>nexhealth sandbox</strong></span></div></section>
<div class="grid"><section class="card"><h2>Incoming appointment</h2><p class="card-intro">This screen is read-only until the voice call completes a booking.</p>
<div class="summary"><div class="summary-row"><span class="summary-label">Source</span><span class="summary-value">NexHealth sandbox</span></div><div class="summary-row"><span class="summary-label">Booking channel</span><span class="summary-value">Telnyx voice call</span></div><div class="summary-row"><span class="summary-label">Status</span><span class="summary-value" id="appointment-status">Waiting for voice booking</span></div></div></section>
<section class="card"><div class="thread-head"><div><strong>Patient conversation</strong><span>two-way sms thread</span></div><div class="thread-status"><span class="dot"></span> live</div></div><div id="escalation-banner" class="escalation-banner"><span class="escalation-dot"></span><strong>human escalation required</strong><span>patient message needs front-desk attention</span></div>
<div id="thread" class="thread"><div class="empty-thread">No messages yet. The patient’s texts will appear here after the call.</div></div><div class="field"><label for="message">Reply to patient</label><textarea id="message" rows="4" placeholder="type a reply to the patient"></textarea></div>
<button class="action" id="send" onclick="sendMessage()">Reply to patient by SMS <span aria-hidden="true">→</span></button><div id="status" class="status" role="status"></div>
<div class="steps"><div class="step"><div class="step-num">1</div><div><strong>Voice agent books</strong><span>The patient completes the booking by phone.</span></div></div><div class="step"><div class="step-num">2</div><div><strong>Front desk receives</strong><span>The completed appointment appears here for review.</span></div></div><div class="step"><div class="step-num">3</div><div><strong>Front desk replies</strong><span>The operator keeps the conversation going over SMS.</span></div></div></div><div class="footnote">Demo data only · no real patient record is modified</div></section></div></div>
<section class="card wide" style="margin-top:20px"><h2>Patient record</h2><p class="card-intro">Read-only details pulled from the NexHealth sandbox after the call.</p><div id="patient-record" class="record-grid"><div class="record-item"><small>status</small><strong>waiting for voice booking</strong></div></div></section>
<section class="card wide" style="margin-top:20px"><h2>Live integration trace</h2><p class="card-intro">Proof of the real Telnyx-to-NexHealth workflow. Each step is updated from backend events.</p><div id="trace-grid" class="trace-grid"><div class="trace-step"><div class="trace-icon">○</div><small>step 1 · identity</small><strong>waiting</strong><span>lookup_patient</span></div><div class="trace-step"><div class="trace-icon">○</div><small>step 2 · scheduling</small><strong>waiting</strong><span>get_available_slots</span></div><div class="trace-step"><div class="trace-icon">○</div><small>step 3 · booking</small><strong>waiting</strong><span>create appointment</span></div><div class="trace-step"><div class="trace-icon">○</div><small>step 4 · messaging</small><strong>waiting</strong><span>Telnyx SMS confirmation</span></div></div></section>
<section class="card wide" style="margin-top:20px"><h2>NexHealth API proof</h2><p class="card-intro">Latest responses from the configured NexHealth sandbox. Sensitive contact fields are omitted from this presentation view.</p><div id="proof-list" class="proof-list"><div class="empty-thread">Waiting for a NexHealth API call.</div></div></section>
<section class="card wide" style="margin-top:20px"><h2>System activity</h2><p class="card-intro">Live events from the Telnyx and NexHealth workflow.</p><div id="activity-list" class="activity-list"><div class="activity-row"><div class="activity-icon">…</div><div><strong>waiting for activity</strong><span>Call the clinic or use the dashboard to start the workflow.</span></div></div></div></section></div>
<script>
async function sendMessage(){const status=document.getElementById('status');const button=document.getElementById('send');button.disabled=true;status.className='status';status.textContent='sending...';
const state=window.demoState||{};const appointment=state.appointment||{};const patient=state.patient||{};const text=document.getElementById('message').value.trim();if(!text){status.className='status error';status.textContent='type a reply first';button.disabled=false;return;}if(!patient.phone_number&&!appointment.start_time){status.className='status error';status.textContent='waiting for the patient booking';button.disabled=false;return;}const body={to_number:patient.phone_number||undefined,patient_name:patient.name||'patient',appointment_time:appointment.start_time||'the scheduled time',message:text};
const response=await fetch('/api/demo/front-desk-sms',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const data=await response.json();button.disabled=false;status.className=response.ok?'status success':'status error';status.textContent=response.ok?'reply sent to patient':'error: '+(data.detail||'request failed');if(response.ok){document.getElementById('message').value='';loadMessages();}}
function escapeHtml(value){return String(value??'').replace(/[&<>\"']/g, character=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[character]));}
async function loadMessages(){const response=await fetch('/api/demo/messages');const data=await response.json();const messages=data.data||[];const thread=document.getElementById('thread');const escalation=document.getElementById('escalation-banner');const pending=messages.find(message=>message.direction==='inbound'&&message.needs_human&&!message.resolved);const resolved=messages.find(message=>message.direction==='inbound'&&message.needs_human&&message.resolved);if(pending){escalation.className='escalation-banner visible';escalation.innerHTML=`<span class="escalation-dot"></span><strong>human escalation required</strong><span>${escapeHtml(pending.escalation_reason||'patient message needs front-desk attention')}</span>`;}else if(resolved){escalation.className='escalation-banner resolved';escalation.innerHTML='<span class="escalation-dot"></span><strong>human escalation resolved</strong><span>front desk replied to the patient</span>';}else{escalation.className='escalation-banner';}if(!messages.length){thread.innerHTML='<div class="empty-thread">No messages yet. The patient’s texts will appear here after the call.</div>';return;}thread.innerHTML=messages.map(message=>{const label=message.direction==='inbound'?'patient':'front desk';const time=new Date(message.time).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'});return `<div class="bubble ${message.direction==='inbound'?'patient':'front-desk'}"><small>${label} · ${time}${message.needs_human?(message.resolved?' · resolved':' · needs human'):''}</small>${escapeHtml(message.text)}</div>`;}).join('');thread.scrollTop=thread.scrollHeight;}
async function loadState(){const response=await fetch('/api/demo/state');const data=await response.json();const state=data.data||{};window.demoState=state;const appointment=state.appointment;const patient=state.patient;const status=document.getElementById('appointment-status');const record=document.getElementById('patient-record');if(!appointment||!patient){status.textContent='Waiting for voice booking';record.innerHTML='<div class="record-item"><small>status</small><strong>waiting for voice booking</strong></div><div class="record-item"><small>next step</small><strong>call the clinic number</strong></div>';return;}status.textContent='Booked · ready for front desk';const when=appointment.start_time?new Date(appointment.start_time).toLocaleString([], {dateStyle:'medium',timeStyle:'short'}):'scheduled';record.innerHTML=`<div class="record-item"><small>patient</small><strong>${escapeHtml(patient.name)}</strong></div><div class="record-item"><small>appointment</small><strong>${escapeHtml(when)}</strong></div><div class="record-item"><small>appointment id</small><strong>${escapeHtml(appointment.id||'sandbox record')}</strong></div><div class="record-item"><small>record source</small><strong>NexHealth sandbox</strong></div>`;}
async function loadActivity(){const response=await fetch('/api/demo/activity');const data=await response.json();const list=document.getElementById('activity-list');const events=data.data||[];const trace=document.getElementById('trace-grid');const names=['voice patient lookup','voice availability checked','appointment booked','patient confirmation sent'];const labels=['verified','slots returned','appointment created','sms delivered'];const detail=['lookup_patient','get_available_slots','create appointment','Telnyx SMS confirmation'];trace.innerHTML=names.map((name,index)=>{const event=events.find(item=>item.action===name);return `<div class="trace-step ${event?'complete':''}"><div class="trace-icon">${event?'✓':'○'}</div><small>step ${index+1} · ${['identity','scheduling','booking','messaging'][index]}</small><strong>${event?labels[index]:'waiting'}</strong><span>${detail[index]}</span></div>`;}).join('');if(!events.length){return;}list.innerHTML=events.map(event=>{const time=new Date(event.time).toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'});return `<div class="activity-row"><div class="activity-icon">${event.source==='Telnyx'?'T':'N'}</div><div><strong>${escapeHtml(event.action)}</strong><span>${escapeHtml(event.source)} · ${escapeHtml(event.detail)}</span></div><div class="activity-time">${time}</div></div>`;}).join('');}
async function loadProof(){const response=await fetch('/api/demo/nexhealth-proof');const data=await response.json();const proof=data.data||[];const list=document.getElementById('proof-list');if(!proof.length){list.innerHTML='<div class="empty-thread">Waiting for a NexHealth API call.</div>';return;}list.innerHTML=proof.map(item=>{const time=new Date(item.timestamp).toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'});return `<div class="proof-item"><div class="proof-meta"><strong>${escapeHtml(item.kind)}</strong><span>${escapeHtml(item.endpoint)} · ${time}</span></div><pre class="proof-json">${escapeHtml(JSON.stringify(item.response,null,2))}</pre></div>`;}).join('');}
loadState();loadMessages();loadActivity();loadProof();setInterval(()=>{loadState();loadMessages();loadActivity();loadProof();},3000);
</script></body></html>"""


@app.get("/api/demo/config")
def demo_config() -> dict[str, Any]:
    settings = get_settings()
    return {
        "telnyx_phone_number": settings.telnyx_phone_number,
        "nexhealth_environment": settings.nexhealth_environment,
        "has_telnyx_key": bool(settings.telnyx_api_key),
        "has_nexhealth_key": bool(settings.nexhealth_api_key),
        "has_nexhealth_scope": bool(
            settings.nexhealth_subdomain and settings.nexhealth_location_id
        ),
    }


@app.post("/api/demo/slots")
def slots(request: SlotRequest) -> dict[str, Any]:
    settings = _nexhealth_settings()
    try:
        client = NexHealthClient(settings.nexhealth_api_key)
        result = client.available_slots(
            subdomain=settings.nexhealth_subdomain,
            location_id=settings.nexhealth_location_id,
            provider_id=settings.nexhealth_provider_id,
            appointment_type_id=settings.nexhealth_appointment_type_id,
            start_date=request.start_date,
            days=request.days,
        )
        record_activity("NexHealth", "availability checked", "provider schedule and bookable slots")
        return result
    except NexHealthError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.post("/api/demo/patients")
def patients(request: PatientLookupRequest) -> dict[str, Any]:
    settings = _nexhealth_settings()
    if not any([request.name, request.phone_number, request.date_of_birth]):
        raise HTTPException(status_code=422, detail="provide a name, phone number, or date of birth")
    try:
        result = NexHealthClient(settings.nexhealth_api_key).patients(
            subdomain=settings.nexhealth_subdomain,
            location_id=settings.nexhealth_location_id,
            name=request.name,
            phone_number=request.phone_number,
            date_of_birth=request.date_of_birth,
        )
        record_activity("NexHealth", "patient lookup", f"matched {len(result.get('data', []))} sandbox record(s)")
        save_proof("patient lookup", "GET /patients", result)
        return result
    except NexHealthError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.get("/api/demo/providers")
def providers() -> dict[str, Any]:
    settings = _nexhealth_settings()
    try:
        result = NexHealthClient(settings.nexhealth_api_key).providers(
            subdomain=settings.nexhealth_subdomain,
            location_id=settings.nexhealth_location_id,
        )
        record_activity("NexHealth", "providers loaded", "Green River Dental provider directory")
        return result
    except NexHealthError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.get("/api/demo/appointment-types")
def appointment_types() -> dict[str, Any]:
    settings = _nexhealth_settings()
    try:
        result = NexHealthClient(settings.nexhealth_api_key).appointment_types(
            subdomain=settings.nexhealth_subdomain,
            location_id=settings.nexhealth_location_id,
        )
        record_activity("NexHealth", "appointment types loaded", "sandbox visit menu")
        return result
    except NexHealthError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.post("/api/voice/patient-lookup")
def voice_patient_lookup(
    request: VoicePatientLookup,
    x_demo_tool_secret: str | None = Header(default=None),
) -> dict[str, Any]:
    """Webhook tool for the voice assistant to find a sandbox patient."""
    _check_voice_tool_secret(x_demo_tool_secret)
    settings = _nexhealth_settings()
    if not request.date_of_birth:
        return {"verified": False, "patients": [], "reason": "date_of_birth_required"}
    if not any([request.name, request.phone_number, request.date_of_birth]):
        raise HTTPException(status_code=422, detail="provide a name, phone number, or date of birth")
    try:
        result = NexHealthClient(settings.nexhealth_api_key).patients(
            subdomain=settings.nexhealth_subdomain,
            location_id=settings.nexhealth_location_id,
            name=request.name,
            phone_number=request.phone_number,
            date_of_birth=request.date_of_birth,
        )
        patients = result.get("data", [])
        match_type = "exact search"
        if not patients and request.name and len(request.name.split()) >= 2:
            parts = request.name.split()
            last_name = parts[-1]
            first_name = " ".join(parts[:-1]).lower()
            fallback = NexHealthClient(settings.nexhealth_api_key).patients(
                subdomain=settings.nexhealth_subdomain,
                location_id=settings.nexhealth_location_id,
                name=last_name,
                phone_number=request.phone_number,
                date_of_birth=request.date_of_birth,
            )
            candidates = fallback.get("data", [])
            close_matches = [
                patient
                for patient in candidates
                if SequenceMatcher(
                    None,
                    first_name,
                    str(patient.get("first_name", "")).lower(),
                ).ratio()
                >= 0.55
            ]
            if len(close_matches) == 1:
                patients = close_matches
                match_type = "fuzzy name match"
        record_activity("NexHealth", "voice patient lookup", f"matched {len(patients)} sandbox record(s)")
        save_proof("voice patient lookup", "GET /patients", result)
        return {"patients": patients, "match_type": match_type}
    except NexHealthError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.post("/api/voice/create-patient")
def voice_create_patient(
    request: VoiceNewPatientRequest,
    x_demo_tool_secret: str | None = Header(default=None),
) -> dict[str, Any]:
    """Create a new synthetic patient in the NexHealth sandbox."""
    _check_voice_tool_secret(x_demo_tool_secret)
    settings = _nexhealth_settings()
    if not settings.nexhealth_provider_id:
        raise HTTPException(status_code=503, detail="nexhealth provider is not configured")
    try:
        result = NexHealthClient(settings.nexhealth_api_key).create_patient(
            subdomain=settings.nexhealth_subdomain,
            location_id=settings.nexhealth_location_id,
            provider_id=settings.nexhealth_provider_id,
            first_name=request.first_name,
            last_name=request.last_name,
            email=request.email,
            phone_number=request.phone_number,
            date_of_birth=request.date_of_birth,
            gender=request.gender,
        )
        patient = result.get("data", {})
        record_activity("NexHealth", "new patient created", "synthetic patient added to the sandbox")
        return {"success": True, "patient": patient}
    except NexHealthError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.post("/api/voice/available-slots")
def voice_available_slots(
    request: VoiceSlotsRequest,
    x_demo_tool_secret: str | None = Header(default=None),
) -> dict[str, Any]:
    """Webhook tool for the voice assistant to offer real sandbox availability."""
    _check_voice_tool_secret(x_demo_tool_secret)
    settings = _nexhealth_settings()
    try:
        result = NexHealthClient(settings.nexhealth_api_key).available_slots(
            subdomain=settings.nexhealth_subdomain,
            location_id=settings.nexhealth_location_id,
            provider_id=settings.nexhealth_provider_id,
            appointment_type_id=settings.nexhealth_appointment_type_id,
            start_date=request.start_date or date.today() + timedelta(days=1),
            days=request.days,
        )
        record_activity("NexHealth", "voice availability checked", "real bookable sandbox slots returned")
        save_proof("availability", "GET /available_slots", result)
        return {
            "availability": result.get("data", []),
            "provider_id": settings.nexhealth_provider_id,
            "appointment_type_id": settings.nexhealth_appointment_type_id,
        }
    except NexHealthError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.post("/api/voice/book-appointment")
def voice_book_appointment(
    request: VoiceBookRequest,
    x_demo_tool_secret: str | None = Header(default=None),
) -> dict[str, Any]:
    """Webhook tool for the voice assistant to create the confirmed sandbox booking."""
    _check_voice_tool_secret(x_demo_tool_secret)
    settings = _nexhealth_settings()
    if request.operatory_id is None:
        raise HTTPException(status_code=422, detail="operatory_id is required from the selected availability slot")
    result = book(
        AppointmentRequest(
            patient_id=request.patient_id,
            provider_id=settings.nexhealth_provider_id or request.provider_id,
            operatory_id=request.operatory_id,
            appointment_type_id=settings.nexhealth_appointment_type_id or request.appointment_type_id,
            start_time=request.start_time,
            end_time=request.end_time,
            patient_name=request.patient_name,
            patient_phone=request.patient_phone,
            note=request.note,
        )
    )
    created = result.get("data", {}).get("appt", {}) if isinstance(result, dict) else {}
    record_activity("Telnyx", "voice booking completed", "confirmed appointment is now visible to the front desk")
    return {
        "success": True,
        "sms_sent": bool(result.get("sms_sent")) if isinstance(result, dict) else False,
        "appointment": {
            "id": created.get("id"),
            "patient_name": request.patient_name,
            "start_time": request.start_time,
            "end_time": request.end_time,
        },
    }


@app.post("/api/demo/book")
def book(request: AppointmentRequest) -> dict[str, Any]:
    settings = _nexhealth_settings()
    appointment: dict[str, Any] = {
        "patient_id": request.patient_id,
        "provider_id": request.provider_id,
        "appointment_type_id": request.appointment_type_id,
        "start_time": request.start_time,
        "end_time": request.end_time,
        "note": request.note,
        "is_guardian": False,
        "is_new_clients_patient": False,
    }
    if request.operatory_id:
        appointment["operatory_id"] = request.operatory_id
    try:
        client = NexHealthClient(settings.nexhealth_api_key)
        result = client.create_appointment(
            subdomain=settings.nexhealth_subdomain,
            location_id=settings.nexhealth_location_id,
            appointment=appointment,
        )
        created = result.get("data", {}).get("appt", {}) if isinstance(result, dict) else {}
        DEMO_STATE["patient"] = {
            "id": request.patient_id,
            "name": request.patient_name or f"patient {request.patient_id}",
            "phone_number": normalize_phone_number(request.patient_phone or settings.patient_phone) or "",
        }
        DEMO_STATE["appointment"] = {
            "id": created.get("id"),
            "start_time": request.start_time,
            "end_time": request.end_time,
            "provider_id": request.provider_id,
            "appointment_type_id": request.appointment_type_id,
        }
        save_proof("appointment booking", "POST /appointments", result)
        _save_state()
        record_activity("NexHealth", "appointment booked", "synthetic appointment created in sandbox")
    except NexHealthError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error

    patient_destination = normalize_phone_number(request.patient_phone or settings.patient_phone)
    sms_sent = False
    if settings.telnyx_api_key and patient_destination:
        message = (
            f"hi {request.patient_name or 'there'}, your appointment is booked for "
            f"{format_appointment_time(request.start_time)}. if you have any further specific questions needing a human, "
            f"reply here and our front desk will help."
        )
        try:
            TelnyxClient(settings.telnyx_api_key).send_sms(
                from_number=settings.telnyx_phone_number,
                to_number=patient_destination,
                text=message,
            )
            append_message(
                {
                    "direction": "outbound",
                    "sender": "front desk",
                    "text": message,
                    "time": datetime.now(timezone.utc).isoformat(),
                }
            )
            record_activity("Telnyx", "patient confirmation sent", "appointment confirmation delivered by SMS")
            sms_sent = True
        except TelnyxError as error:
            record_activity("Telnyx", "patient confirmation failed", str(error), status="error")
    result["sms_sent"] = sms_sent
    return result


@app.post("/api/demo/front-desk-sms")
def front_desk_sms(request: FrontDeskMessage) -> dict[str, str]:
    settings = get_settings()
    if not settings.telnyx_api_key or not settings.telnyx_phone_number:
        raise HTTPException(status_code=503, detail="telnyx configuration is incomplete")
    destination = normalize_phone_number(request.to_number or settings.patient_phone)
    if not destination:
        raise HTTPException(status_code=503, detail="front desk destination is not configured")
    text = request.message or (
        f"hi {request.patient_name}, your appointment is confirmed for "
        f"{format_appointment_time(request.appointment_time)}. {request.summary}".strip()
    )
    try:
        TelnyxClient(settings.telnyx_api_key).send_sms(
            from_number=settings.telnyx_phone_number,
                to_number=destination,
            text=text,
        )
        append_message(
            {
                "direction": "outbound",
                "sender": "front desk",
                "text": text,
                "time": datetime.now(timezone.utc).isoformat(),
            }
        )
        resolve_pending_escalations()
        record_activity("Telnyx", "patient SMS reply sent", "front desk message delivered to the patient")
    except TelnyxError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return {"status": "sent"}
