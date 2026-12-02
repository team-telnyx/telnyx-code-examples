---
name: acp-voice-intake-agent
title: "Run a GP surgery phone intake agent on the Telnyx Agents SDK"
description: "A voice agent that answers a surgery's phone line and runs a scripted patient intake (name, date of birth, postcode, emergency screening, symptom onset) on the Agent Control Plane, with Kimi-K2.6, Deepgram Flux and a British Telnyx Ultra voice."
language: typescript
framework: agent-control-plane
telnyx_products: [Agent Control Plane, AI Inference, Voice AI, Edge Compute]
channel: [voice]
---

# Run a GP surgery phone intake agent on the Telnyx Agents SDK

> **Beta.** The Agent Control Plane is in beta; behavior and CLI flags can change between releases. See the [beta limitations](https://developers.telnyx.com/docs/agents/beta-limitations).

Sam answers the phone at Meadowbank Surgery, a fictional GP practice in England. A caller gives a reason for calling, and Sam runs a fixed intake: name, surname spelling, date of birth, postcode, two emergency screens, how long ago the problem started and how it started. Sam then reads back a summary and says goodbye.

The agent is the Agent Control Plane's managed voice loop with one change: it runs **Kimi-K2.6 with thinking turned off**. `agent.json` has no setting for that, so this example is the *code kind*. `src/index.ts` is the managed loop exported by `telnyx-acp export`, with a model client that adds `enable_thinking: false` to every request.

> **Demo only.** The screening questions are illustrative. This is not a medical device and must not be used to triage real patients.

## Why Telnyx

Telnyx is an **AI Communications Infrastructure** platform: the phone number, the call audio, speech-to-text, the model and text-to-speech all run on Telnyx. The agent is deployed to Edge Compute with one CLI and one account, with no third-party voice provider to stitch in and no provider keys in the project.

## Telnyx API Endpoints Used

This example ships an agent class, not an HTTP server. The Agent Control Plane wires these for you when you run `telnyx-acp deploy`:

- **Telnyx Inference**: `POST /v2/ai/chat/completions` with `moonshotai/Kimi-K2.6` and `enable_thinking: false` — [API reference](https://developers.telnyx.com/api/inference/chat-completions)
- **Speech to Text**: Deepgram Flux over the Telnyx STT WebSocket, for transcription and end-of-turn detection — [STT overview](https://developers.telnyx.com/docs/voice/stt/overview)
- **Text to Speech**: `POST /v2/text-to-speech/speech` with a Telnyx Ultra British voice (`Telnyx.Ultra.1e9b9b3d-d2ce-4cac-9d05-bc36a63fa28e`) — [TTS overview](https://developers.telnyx.com/docs/voice/tts/overview)
- **Call Control**: one application created and wired by `deploy`, which answers each call with a media stream to the agent — [API reference](https://developers.telnyx.com/api-reference/call-control)

## Architecture

```
  Caller dials the surgery number
        │
        ▼
  ┌──────────────────────┐
  │ Telnyx number         │  deploy wires a Call Control application
  └──────────┬───────────┘
             ▼  media stream
  ┌──────────────────────┐      agent.json       ┌──────────────────────────┐
  │ Edge Compute function │ ◄─────────────────────│ acp-voice-intake-agent/  │
  │ one instance per call │      src/index.ts     └──────────────────────────┘
  └──────────┬───────────┘
             ▼  each caller turn
  ┌──────────────────────┐
  │ Deepgram Flux (STT)   │  end of turn: eager 0.5, confirmed 0.8, 2 s timeout
  │ Kimi-K2.6, no thinking│  reply streamed sentence by sentence
  │ Telnyx Ultra (TTS)    │  British voice
  └──────────────────────┘
```

Each call is its own instance of `AcpVoiceIntakeAgent`. The greeting in `voice.greeting` plays the moment the call is answered; every turn after that goes straight to the model, and each sentence of the reply is spoken as soon as it is written.

## Environment Variables

| Variable | Type | Example | Required | Description | Where to get it |
|----------|------|---------|----------|-------------|-----------------|
| `TELNYX_API_KEY` | `string` | `KEY0123456789ABCDEF` | **yes** | Telnyx API v2 key, used by `telnyx-acp` in scripts and CI instead of `telnyx-acp login` | [Portal](https://portal.telnyx.com/api-keys) · [CLI: `telnyx auth`](https://developers.telnyx.com/development/cli) |

> **Agent / CLI access** — provision resources programmatically with the [Telnyx CLI](https://developers.telnyx.com/development/cli):
>
> ```bash
> telnyx auth login
> telnyx available-phone-numbers list --country US --features voice
> telnyx number-orders create --phone-number +15551234567
> ```
>
> Full API discovery: [llms-full.txt](https://developers.telnyx.com/llms-full.txt) · [CLI docs](https://developers.telnyx.com/development/cli)

## Setup

```bash
git clone https://github.com/team-telnyx/telnyx-code-examples.git
cd telnyx-code-examples/acp-voice-intake-agent
cp .env.example .env    # ← fill in your credentials

# Prerequisites: Node.js >= 22.13 and telnyx-edge >= 0.5.7 on your PATH
npm install -g @telnyx/acp
npm install             # src/index.ts imports @telnyx/acp/managed
telnyx-acp validate     # checks agent.json; every problem names the field and the fix
```

Give the agent a number and deploy it. Phone calls do not reach `telnyx-acp dev`, so calls need a deploy:

```bash
telnyx-acp numbers                      # lists voice-enabled numbers in your account
telnyx-acp add phone +15550001234
telnyx-acp deploy --dry-run             # the plan; writes nothing
telnyx-acp deploy                       # builds, ships, wires the number
telnyx-acp status                       # function, revision, numbers, webhook health
```

Call the number. The first call after a deploy can take several seconds to connect while the agent starts; place one short call first before demoing. To remove everything `deploy` created: `telnyx-acp delete acp-voice-intake-agent`.

## API Reference

The deployed agent answers calls on its number. The CLI is the rest of its surface:

| Surface | Command | What it does |
|---------|---------|--------------|
| Status | `telnyx-acp status` | Function, revision, each number, webhook health |
| Logs | `telnyx-acp logs --since 10m` | One JSON line per runtime event: `voiceWake`, `voiceCall`, `voiceTurn`, `voiceFiller`, `modelStream` |
| Turn timing | `telnyx-acp logs --since 10m \| grep voiceTurn` | Per turn: the transcript, `toFirstAudioMs`, and the milliseconds to the model's first token and to the first synthesized audio |
| Voice knobs | `telnyx-acp set voice.<knob> <value>` | Changes `agent.json`, applied on the next `deploy` |
| Revisions | `telnyx-acp versions acp-voice-intake-agent` | Every deploy is a new revision |

The intake script, greeting and voice live in `spec` in `src/index.ts`; after `export`, `agent.json` no longer reads an `instructions.md`. See [API.md](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/acp-voice-intake-agent/API.md) for each `voice` setting.

## Troubleshooting

| Issue | Cause | Fix |
|-------|-------|-----|
| Several seconds of silence, or "One moment" and then nothing, after each caller turn | The model is thinking before it speaks (a model or client without `enable_thinking: false`) | Keep the `completions` override in `src/index.ts`, or use a non-reasoning model such as `meta-llama/Llama-3.3-70B-Instruct` |
| `Could not resolve "@telnyx/acp/managed"` when bundling | The project's dependencies are not installed | Run `npm install` in this folder |
| The first call after a deploy rings, answers and stays silent | The agent instance was not ready when the call's audio stream connected (`voiceWake` timeout, then `streaming.failed` in the logs) | Call again; place one short warm-up call after each deploy |
| The agent goes silent part-way through a call | A text-to-speech request did not return (`voiceTurn` lines with `synthesisRequested` but no `synthesisFirstAudio`) | Hang up and call again; check `telnyx-acp logs` for the turn |
| `telnyx-acp add phone` fails at `deploy` | Number missing from the account or not yet active | Check `telnyx-acp numbers`; buy one in [Mission Control → Numbers](https://portal.telnyx.com/#/app/numbers/search-numbers) |
| A TeXML application's webhook answers 501 | TeXML channels are not handled yet | Use a phone number (`add phone`) or a Call Control application channel |

## Related Examples

- [Turn a phone number into an AI business line with the Agent Control Plane](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/acp-business-line/README.md)
- [Voice agent that holds a call on Edge Compute (TypeScript)](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/edge-voice-agent-holds-call/README.md)
- [Customer agent on Edge Compute (TypeScript)](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/edge-customer-agent-typescript/README.md)
- [Build a complete voice AI agent with Telnyx (Python)](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/build-voice-ai-agent-python/README.md)

## Agent Discovery

This example is part of the [Telnyx Code Examples](https://github.com/team-telnyx/telnyx-code-examples) catalog.

- **Agent signup**: [telnyx.com/agent-signup.md](https://telnyx.com/agent-signup.md) — automated account provisioning via agent mail; get an API key with no human intervention
- **Agent CLI**: [github.com/team-telnyx/ai/tree/main/cli](https://github.com/team-telnyx/ai/tree/main/cli) — composite commands for agents ([commands reference](https://github.com/team-telnyx/ai/tree/main/cli/src/commands))
- **Agent skills**: [github.com/team-telnyx/ai/tree/main/skills](https://github.com/team-telnyx/ai/tree/main/skills)
- **Telnyx AI repo**: [github.com/team-telnyx/ai](https://github.com/team-telnyx/ai)
- **LLM-optimized docs**: [`llms-full.txt`](https://developers.telnyx.com/llms-full.txt)
- **Example index**: [`llms.txt`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/llms.txt)
- **Telnyx CLI (human)**: [developers.telnyx.com/development/cli](https://developers.telnyx.com/development/cli) — `go install github.com/team-telnyx/telnyx-cli/cmd/telnyx@latest`

## Resources

- [Agent Control Plane overview](https://developers.telnyx.com/docs/agents)
- [Agent Control Plane — getting started](https://developers.telnyx.com/docs/agents/get-started)
- [Voice configuration](https://developers.telnyx.com/docs/agents/voice)
- [`agent.json` reference](https://developers.telnyx.com/docs/agents/reference/agent-json)
- [`telnyx-acp export`](https://developers.telnyx.com/docs/agents/cli/export)
- [Agent Control Plane beta limitations](https://developers.telnyx.com/docs/agents/beta-limitations)
- [Voice AI product page](https://telnyx.com/products/voice-ai-agents)
- [Telnyx pricing](https://telnyx.com/pricing)
