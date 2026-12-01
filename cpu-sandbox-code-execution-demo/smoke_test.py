"""Smoke tests for the CPU Sandbox Code Execution Demo.

Run with: python -m pytest smoke_test.py -v
No network access, no telnyx-edge CLI, and no real sandbox are required —
DEMO_MODE defaults to true so every control-plane call is simulated. The demo
shim is stateful, so these tests also assert the acceptance-criteria
behaviours: cp round-trips uploaded bytes, and exec while paused fails 409.
"""

import os

os.environ.setdefault("DEMO_MODE", "true")

import pytest  # noqa: E402  (import after env setup on purpose)

import app as app_module  # noqa: E402  (import after env setup on purpose)

SANDBOX_ID = "sbx-demo-0001"


@pytest.fixture(autouse=True)
def fresh_demo_state():
    """Reset the demo shim before and after every test (order-independent)."""
    app_module.reset_demo_state()
    yield
    app_module.reset_demo_state()


def test_module_imports() -> None:
    assert app_module.app is not None
    assert app_module.sandbox_client is not None


def test_demo_mode_is_default() -> None:
    assert app_module.DEMO_MODE is True


def test_routes_registered() -> None:
    rules = {rule.rule for rule in app_module.app.url_map.iter_rules()}
    expected = {
        "/sandboxes",
        "/sandboxes/<sandbox_id>/exec",
        "/sandboxes/<sandbox_id>/files",
        "/sandboxes/<sandbox_id>/pause",
        "/sandboxes/<sandbox_id>/resume",
        "/demo/run",
    }
    assert expected.issubset(rules)


def test_create_sandbox_returns_running_id() -> None:
    client = app_module.app.test_client()
    resp = client.post("/sandboxes", json={"image": "python:3.12-slim", "name": "cpu-demo"})
    assert resp.status_code == 201
    body = resp.get_json()
    assert body["id"]
    assert body["status"] == "running"


def test_exec_returns_expected_stdout() -> None:
    client = app_module.app.test_client()
    resp = client.post(f"/sandboxes/{SANDBOX_ID}/exec", json={"command": ["python3", "-c", "print(1)"]})
    assert resp.status_code == 200
    # Demo mode returns the exact stdout the demo script produces.
    assert resp.get_json()["stdout"] == app_module.DEMO_RESULT_CONTENT


def test_file_roundtrip_returns_uploaded_bytes() -> None:
    """Acceptance criterion 3: what goes in is exactly what comes back out."""
    client = app_module.app.test_client()
    payload = '{"ok": true, "n": 42}'
    upload = client.post(
        f"/sandboxes/{SANDBOX_ID}/files",
        json={"remote_path": "/tmp/result.json", "content": payload},
    )
    assert upload.status_code == 201
    assert upload.get_json()["bytes"] > 0

    download = client.get(f"/sandboxes/{SANDBOX_ID}/files", query_string={"path": "/tmp/result.json"})
    assert download.status_code == 200
    assert download.get_json()["content"] == payload


def test_download_of_missing_file_errors() -> None:
    client = app_module.app.test_client()
    resp = client.get(f"/sandboxes/{SANDBOX_ID}/files", query_string={"path": "/tmp/never-written.json"})
    assert resp.status_code == 502
    assert resp.get_json()["error"] == "file transfer produced no local file"


def test_pause_changes_status_and_list_reflects_it() -> None:
    client = app_module.app.test_client()
    # The shim starts from a seeded `running` sandbox, so `paused` below is a
    # real state change caused by the pause — not a hard-coded value.
    assert app_module._demo_state.status == "running"

    paused = client.post(f"/sandboxes/{SANDBOX_ID}/pause")
    assert paused.status_code == 200
    assert paused.get_json()["status"] == "paused"

    listed = client.get("/sandboxes")
    assert listed.status_code == 200
    assert listed.get_json()["sandboxes"][0]["status"] == "paused"


def test_exec_after_pause_returns_409() -> None:
    """Acceptance criterion 4: a paused sandbox refuses further exec calls."""
    client = app_module.app.test_client()
    assert client.post(f"/sandboxes/{SANDBOX_ID}/pause").status_code == 200

    resp = client.post(f"/sandboxes/{SANDBOX_ID}/exec", json={"command": ["echo", "still-alive"]})
    assert resp.status_code == 409
    assert resp.get_json()["error"] == "sandbox is not running (paused)"


def test_resume_restores_exec() -> None:
    client = app_module.app.test_client()
    assert client.post(f"/sandboxes/{SANDBOX_ID}/pause").status_code == 200
    assert client.post(f"/sandboxes/{SANDBOX_ID}/exec", json={"command": ["echo", "hi"]}).status_code == 409

    resumed = client.post(f"/sandboxes/{SANDBOX_ID}/resume")
    assert resumed.status_code == 200
    assert resumed.get_json()["status"] == "running"
    assert client.post(f"/sandboxes/{SANDBOX_ID}/exec", json={"command": ["echo", "hi"]}).status_code == 200


def test_invalid_image_rejected() -> None:
    client = app_module.app.test_client()
    resp = client.post("/sandboxes", json={"image": "bad image; rm -rf /"})
    assert resp.status_code == 400


def test_invalid_sandbox_id_rejected() -> None:
    client = app_module.app.test_client()
    resp = client.post("/sandboxes/bad$id/exec", json={"command": ["ls"]})
    assert resp.status_code == 400


def test_path_traversal_rejected() -> None:
    client = app_module.app.test_client()
    resp = client.get(f"/sandboxes/{SANDBOX_ID}/files", query_string={"path": "../../etc/passwd"})
    assert resp.status_code == 400


def test_empty_command_rejected() -> None:
    client = app_module.app.test_client()
    resp = client.post(f"/sandboxes/{SANDBOX_ID}/exec", json={"command": []})
    assert resp.status_code == 400


def test_demo_flow_end_to_end() -> None:
    """The /demo/run transcript proves every acceptance criterion in one flow."""
    client = app_module.app.test_client()
    resp = client.post("/demo/run")
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["sandbox_id"]
    steps = [entry["step"] for entry in body["transcript"]]
    assert steps == [
        "create",
        "cp (upload)",
        "exec",
        "cp (download)",
        "pause",
        "list",
        "exec (after pause)",
    ]
    # The post-pause exec surfaces the 409 inside the transcript.
    post_pause = body["transcript"][-1]
    assert post_pause["status_code"] == 409
    assert post_pause["error"] == "sandbox is not running (paused)"
    # create and list reflect the lifecycle: running -> paused.
    assert body["transcript"][0]["result"]["status"] == "running"
    assert body["transcript"][5]["result"]["sandboxes"][0]["status"] == "paused"
    # The download step round-trips the bytes the exec produced.
    exec_step = next(e for e in body["transcript"] if e["step"] == "exec")
    download_step = next(e for e in body["transcript"] if e["step"] == "cp (download)")
    assert download_step["content"] == exec_step["result"]["stdout"]
