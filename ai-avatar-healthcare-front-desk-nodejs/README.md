---
name: ai-avatar-healthcare-front-desk-nodejs
title: "AI Avatar Healthcare Front Desk"
description: "A browser-based Telnyx AI Assistant demo for a fictional clinic: live voice and avatar video, optional camera vision, and a concise care-team handoff."
language: javascript
framework: nodejs
telnyx_products: [AI Assistants, AI Avatars]
channel: [voice, video]
---

# AI Avatar Healthcare Front Desk

This example shows how a fictional healthcare provider can offer an always-available virtual front desk for a virtual appointment. The assistant can listen, speak, receive camera frames when the patient chooses to show something relevant, and capture a short note for a nurse or clinician to review.

The sample uses synthetic patient data and the fictional **Northstar Clinic** brand. It is a demo experience, not a diagnostic system or a claim of HIPAA compliance.

## Architecture

```mermaid
flowchart LR
  Browser[Patient browser\nvoice + camera + avatar UI]
  Server[Node.js server\nstatic UI + WebSocket proxy]
  Assistant[Telnyx AI Assistant\nvoice + vision]
  Avatar[Telnyx AI Avatar\nWebRTC audio/video]
  Handoff[Demo care-team handoff\nrecap + submitted state]

  Browser <-->|WebSocket media/events| Server
  Server -->|API key stays server-side| Assistant
  Assistant <-->|assistant conversation| Server
  Assistant -->|avatar session| Avatar
  Avatar -->|WebRTC media| Browser
  Browser -->|synthetic recap after call| Handoff
```

The browser never receives `TELNYX_API_KEY`. The server uses it to proxy the assistant conversation, while the browser receives only the assistant identifier needed to initialize the session.

## Telnyx products used

- **AI Assistants** for the conversational workflow
- **AI Avatars** for synchronized assistant audio/video
- **Vision input** for optional camera frames during the conversation

## Why Telnyx

Telnyx is **AI Communications Infrastructure** for voice, video, messaging, and AI workflows. This example combines a Telnyx AI Assistant with an avatar conversation and a server-side media boundary so the application can deliver a conversational front desk without exposing provider credentials to the browser.

## Prerequisites

- Node.js 20 or later
- A Telnyx API key
- A Telnyx AI Assistant configured for an avatar and vision input
- A browser with camera/microphone support, such as Chrome or Safari

## Run locally

```bash
git clone https://github.com/team-telnyx/telnyx-code-examples.git
cd telnyx-code-examples/ai-avatar-healthcare-front-desk-nodejs
npm install
cp .env.example .env
```

Set the values in `.env`:

```dotenv
PORT=8788
TELNYX_API_KEY=your_api_key
TELNYX_ASSISTANT_ID=your_assistant_id
```

Start the server:

```bash
npm run dev
```

Open `http://127.0.0.1:8788`, allow camera and microphone access, and select **Talk to Lin**.

## What to look for

1. The browser asks for consent before opening the camera and microphone.
2. The avatar conversation uses a server-side WebSocket proxy so the API key stays out of browser code.
3. The patient can point to where a symptom is located when describing it verbally is difficult.
4. The UI turns the conversation into a concise recap and shows that it was submitted for care-team review.

The care-team update is intentionally represented as local demo state. A production implementation would replace it with an authenticated backend workflow and a secure message, phone, or email channel.

## API surface in this example

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Reports whether Telnyx configuration is present |
| `GET` | `/api/config` | Returns non-secret browser configuration |
| `POST` | `/api/session` | Creates a synthetic demo session record |
| `GET` | `/ws/avatar` | Proxies the browser conversation to Telnyx |

## Safety and privacy notes

- Never commit `.env` or put an API key in browser JavaScript.
- Use synthetic names and data when demonstrating this project.
- Do not present the assistant as a clinician or use it to diagnose, prescribe, or triage emergencies.
- Before using real protected health information, add authentication, authorization, audit logging, retention controls, secure storage, incident response, and the required contractual and compliance review.

## Agent discovery

This example is easiest to discover under the use case `ai-avatar-healthcare-front-desk` and the product category `ai`. The assistant is a virtual front desk, not a clinician.

## Related examples

- [Create an AI Assistant](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/create-ai-assistant-nodejs/README.md)
- [Chat with an AI Assistant](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/chat-with-ai-assistant-nodejs/README.md)
- [Patient Access Hospital Demo](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/patient-access-hospital-demo/README.md)

## Troubleshooting

- If the call does not start, check `/api/health`, the assistant ID, and browser permissions.
- If the assistant has no voice, inspect the browser console and developer diagnostics for WebSocket and media-track state.
- If avatar video is unavailable, keep the voice conversation available and inspect the avatar WebRTC negotiation events.
- Do not log API keys, access tokens, raw patient media, or real patient data.

## Files

- `server.js` — static server and server-side WebSocket proxy
- `public/index.html` — Northstar Clinic portal, call UI, camera/vision flow, and demo handoff state
- `.env.example` — names of required local environment variables without secrets
- `GUIDE.md` — walkthrough of the implementation and demo flow
- `API.md` — endpoint and WebSocket reference
