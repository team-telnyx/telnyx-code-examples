# Build an AI Avatar Healthcare Front Desk

## Goal

Give a patient a short, human-feeling way to ask for help before or during a virtual appointment. The assistant captures the concern, uses camera vision only when the patient chooses to show something relevant, and leaves a concise note for the care team.

## Request flow

1. The browser requests camera and microphone permission.
2. The browser opens `/ws/avatar` on the local server.
3. The server opens the Telnyx assistant conversation using the API key from the process environment.
4. Audio is streamed to the conversation and avatar audio/video is returned to the browser over WebRTC.
5. The browser can send a fresh camera frame when the patient asks the assistant to look at something relevant, such as pointing to where discomfort is located.
6. When the demo ends, the portal displays a recap and a submitted-for-review state.

## Prompt design

Keep the assistant prompt short and operational. It should:

- identify itself as a virtual front desk assistant, not a clinician
- say when camera vision is active and never pretend to see
- ask the patient to show or point to a relevant location when useful
- wait until the patient finishes speaking before replying
- keep responses to one or two short sentences
- capture the patient’s concern without diagnosing
- direct emergencies to local emergency services or the care team’s urgent channel

## Production handoff

The recap in this example is local UI state for demonstration. Replace it with a backend endpoint that authenticates the patient, stores the minimum necessary note, records an audit event, and notifies the appropriate care team. A future version could allow the care team to reply through a secure portal message, phone call, or email.

## Troubleshooting

- If the call does not start, check `/api/health`, the assistant ID, and browser permissions.
- If the assistant has no voice, inspect the browser console and the developer diagnostics panel for WebSocket and media-track state.
- If the avatar video is unavailable, keep the voice conversation available and inspect the avatar WebRTC negotiation events.
- Do not log API keys, access tokens, raw patient media, or real patient data.
