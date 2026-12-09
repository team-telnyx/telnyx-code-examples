# Telnyx + NexHealth healthcare voice assistant

This example combines a Telnyx voice assistant, NexHealth's sandbox API, Telnyx SMS, and a small front-desk inbox. It is a webinar/local proof of concept, not a production EHR integration and not a HIPAA compliance claim.

## What the demo does

1. A patient calls a Telnyx number.
2. The assistant asks whether the caller is new or returning and verifies a returning patient with name and date of birth.
3. Assistant tools call NexHealth to look up or create the patient, retrieve sandbox availability, and create an appointment.
4. The application sends a readable confirmation by SMS.
5. A later patient SMS reaches the front-desk inbox. Requests such as insurance verification, clinical guidance, records, or a specific clinician are marked `human escalation required`.
6. A front-desk reply is sent through Telnyx and changes the thread to `resolved`.

The front-desk page is a demonstration UI, not a replacement for an EHR UI.

## Architecture

```mermaid
flowchart LR
    P[Patient phone] <--> N[Telnyx phone number]
    N <--> T[TeXML voice application]
    T <--> A[Telnyx AI Assistant]
    A <--> E[Edge Compute app]
    E <--> L[Patient lookup or create]
    E <--> S[Available slots]
    E <--> B[Create appointment]
    L <--> X[NexHealth sandbox API]
    S <--> X
    B <--> X
    E <--> M[Telnyx SMS API]
    M <--> P
    E --> D[Front-desk inbox\nserved by Edge Compute]
```

TeXML is the telephony bridge between the number and assistant. The assistant is the conversation engine. Edge Compute is the application layer that keeps NexHealth credentials out of the assistant prompt and exposes narrowly scoped tools. The lookup, availability, and booking tools are called sequentially and only when needed; their responses return to the assistant, which continues the live voice conversation. The front-desk inbox is served by the same Edge Compute application in this demo, while SMS is a separate two-way messaging path.

## What is real and what is synthetic

The NexHealth requests are real API requests, and the sandbox can create and return sandbox appointments. The default NexHealth demo practice is synthetic: it is not a live Dentrix, Epic, or other clinic EHR. A production EHR connection requires a clinic-authorized NexHealth sync and separate security, privacy, and operational review.

The sample contains no patient record, phone number, API key, assistant ID, function ID, or SQL database ID. Create your own values and keep secrets outside source control.

## Data and security boundaries

- Use only NexHealth sandbox data for demos. Do not put real PHI in this repository or webinar.
- The NexHealth API key is loaded from an environment variable or Edge secret, never from assistant instructions.
- Telnyx carries voice and SMS traffic. Configure retention, access control, logging, and required contractual controls for your deployment.
- The local front-desk UI stores demo state in SQLite. The included Edge manifest shows the SQLDB binding pattern, but this sample has not migrated its application state to SQLDB; do not describe it as a production durable database.
- Webhook signature validation and authenticated front-desk access are not implemented in this teaching sample. Add both before handling real patient information.
- A BAA, a configured HIPAA-eligible workflow, least-privilege credentials, audit logging, and an approved EHR connection are deployment requirements; the sandbox does not prove them automatically.

## Repository layout

```text
app/                 FastAPI application for local development
function/            Edge Compute adapter plus a copy of the app package
.env.example         Configuration names only; no credentials
func.toml.example    Safe deployment template; fill in your own IDs
requirements.txt     Python runtime dependencies
```

The `function/app` copy keeps the Edge Compute package self-contained. If you change application code, update both `app/` and `function/app/` before shipping. Check them with `diff -ru app function/app`; the only intentional difference is `function/func.py`.

## Prerequisites

- Python 3.11+
- A Telnyx account with a phone number, messaging profile, TeXML application, and AI assistant
- A NexHealth developer sandbox, bearer key, sandbox subdomain, location ID, and IDs selected from that sandbox for the appointment type and provider
- The Telnyx Edge Compute CLI installed and authenticated if you want to deploy

Do not copy identifiers from another organization's demo. Retrieve your own provider, appointment-type, and location IDs from the NexHealth sandbox/API.

## Run locally

```bash
cd healthcare-voice-ai-nexhealth
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Fill .env with your own sandbox and Telnyx values.
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000/` for the front-desk demo. Check configuration without revealing secrets:

```bash
curl http://127.0.0.1:8000/health
curl http://127.0.0.1:8000/api/demo/config
```

For a phone call or inbound SMS to reach your laptop, expose the service through a reviewed HTTPS tunnel, then use that URL in Telnyx webhook configuration. Do not paste a tunnel URL into source code.

## NexHealth setup

1. Create or join a NexHealth developer sandbox.
2. Generate a sandbox bearer key and store it as `NEXHEALTH_API_KEY` locally or as an Edge secret.
3. Record the sandbox subdomain and location ID.
4. Query the sandbox for providers and appointment types, then choose IDs for the demo.
5. Configure assistant webhook tools to call the deployed routes below.

The application authenticates to NexHealth, then calls the patients, providers, appointment types, available slots, and appointments endpoints. The assistant should collect the minimum identity information needed and should not invent patient or availability data.

## Assistant and Telnyx wiring

Create the voice assistant separately in your Telnyx organization. Point its tools at your deployed HTTPS base URL:

| Tool | Route | Purpose |
| --- | --- | --- |
| Patient lookup | `/api/voice/patient-lookup` | Verify a returning patient by name, date of birth, and optionally phone |
| Create patient | `/api/voice/create-patient` | Create a new sandbox patient after consent and required fields |
| Available slots | `/api/voice/available-slots` | Return bookable NexHealth slots |
| Book appointment | `/api/voice/book-appointment` | Create the appointment and send the SMS confirmation |

Point the TeXML application's voice URL at `/api/voice/texml`. Point the Telnyx messaging webhook at `/api/telnyx/webhook`. Assistant creation is left to the operator because assistant IDs, voices, tools, and phone-number assignments belong to the operator's Telnyx organization.

The confirmation text is generated from appointment data and formatted for people, for example:

> hi Maria Lee, your appointment is booked for December 3rd at 9:00 AM PT. if you have any further specific questions needing a human, reply here and our front desk will help.

Use the clinic's actual timezone. Do not label a New York timestamp as Pacific Time; convert it or configure the clinic timezone correctly.

## Edge Compute deployment

CLI flags can change. Confirm them with `telnyx-edge --help` in the version you install:

```bash
telnyx-edge new-func --language python --name healthcare-voice-ai-nexhealth
```

Use the generated function directory as the deployment directory. Copy this example's `app/`, `function/`, `requirements.txt`, and `.env.example` into it, then create a local `func.toml` from `func.toml.example`. Do not commit `func.toml` after it contains account-specific IDs.

If you want a SQLDB binding, create one in your own account and put its ID in the generated manifest. The binding is a deployment resource; it does not automatically migrate the SQLite code in this sample. Either keep state ephemeral for a webinar or explicitly implement and test a SQLDB repository before claiming durable persistence.

Add secrets using the CLI version's secret command, for example:

```bash
telnyx-edge secrets add NEXHEALTH_API_KEY '<your-nexhealth-sandbox-key>'
telnyx-edge secrets add TELNYX_API_KEY '<your-telnyx-api-key>'
```

Set non-secret values in the manifest or deployment environment. Then ship and inspect the function:

```bash
telnyx-edge ship --from-dir . --yes
telnyx-edge inspect
telnyx-edge logs
```

After deployment, update the Telnyx TeXML and messaging webhook URLs to use the Edge HTTPS URL. Test `/health`, then one sandbox lookup, availability check, booking, confirmation SMS, and human-escalation reply before the webinar.

## Testing and review checklist

```bash
python3 -m compileall -q app function
diff -ru app function/app
rg -n "(api[_-]?key|bearer|password|secret|func_id|sqldb|phone_number)" . --glob '!README.md' --glob '!*.example' --glob '!*.pyc'
```

Before publishing or presenting:

- confirm no `.env`, SQLite database, virtual environment, or generated deployment manifest is tracked;
- use a NexHealth sandbox key and synthetic patient data;
- verify the assistant asks for date of birth before returning-patient booking;
- verify an unknown/new patient path is explicit and does not silently match another patient;
- verify appointment time and timezone in both the call and SMS;
- verify the SMS arrives and a front-desk reply changes escalation to resolved;
- verify an invalid NexHealth key fails safely without exposing the key in logs;
- test the deployed URL, not only localhost.

## Adapting this example

Fork or copy the directory, create your own NexHealth sandbox and Telnyx resources, fill in `.env` locally, create your own assistant tools, and deploy your own Edge function. Replace the sample clinic branding and appointment types in the UI. For a real clinic, replace the sandbox with an approved NexHealth connection to the clinic's EHR and complete the clinic's HIPAA/security review before enabling patient communications.

## Important limitations

This is a webinar-quality integration sample. It does not provide production authentication, authorization, audit logging, webhook signature verification, durable SQLDB persistence, clinical decision support, insurance verification, or a guarantee of HIPAA compliance. Its value is showing the integration boundary: Telnyx handles the conversation and communications, while NexHealth remains the healthcare-system API that owns the sandbox patient and appointment records.

<!-- End of example documentation. -->
