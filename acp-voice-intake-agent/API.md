# API Reference — acp-voice-intake-agent

This example ships an agent class, not an HTTP server. The surface below is what the Agent Control Plane exposes for it once you run `telnyx-acp deploy`.

> **Beta.** The Agent Control Plane is in beta. See [beta limitations](https://developers.telnyx.com/docs/agents/beta-limitations).

## Files

| File | What it is |
|------|------------|
| `agent.json` | The agent spec: name, `kind: "code"`, model, `entry`, the `voice` block, phone numbers (added with `telnyx-acp add phone`) |
| `src/index.ts` | `AcpVoiceIntakeAgent`: the managed voice loop, the intake script in `spec.instructions`, and the model client that sends `enable_thinking: false` |
| `package.json` | `@telnyx/acp` and `@telnyx/edge-runtime`, pinned |
| `.telnyx/` | Written by `deploy` on every run; never edited or committed |

## Calls

| Event | What happens |
|-------|--------------|
| Inbound call to the agent's number | The Call Control application created by `deploy` answers it with a media stream to a new instance of the agent; one call is one instance |
| Call answered | `voice.greeting` is spoken verbatim |
| Caller turn | Deepgram Flux signals the end of the turn; the transcript goes to `moonshotai/Kimi-K2.6` with thinking off; each sentence of the reply is synthesized with the Ultra voice and played |
| Caller talks over the agent | Two words stop the agent's reply (`voice.bargeIn`, default on) |
| Caller hangs up | The instance ends the call's session |

The agent does not hang up or transfer on its own: after the closing line it waits for the caller to hang up.

## `voice` settings used

| Setting | Value | Effect |
|---------|-------|--------|
| `voice.greeting` | `Hello there. I'm Sam, an AI from Meadowbank Surgery. How can I help you today?` | Spoken the moment the call is answered |
| `voice.stt.eagerEotThreshold` | `0.5` | Confidence at which the reply starts early; the words are then confirmed or the reply is discarded |
| `voice.stt.eotThreshold` | `0.8` | Confidence that confirms the caller has finished |
| `voice.stt.eotTimeoutMs` | `2000` | Silence after which the turn ends regardless |
| `voice.tts.voice` | `Telnyx.Ultra.1e9b9b3d-d2ce-4cac-9d05-bc36a63fa28e` | A British English Telnyx Ultra voice; Ultra voices are addressed by UUID |

Every other `voice` knob keeps its default. Change one with `telnyx-acp set voice.<knob> <value>` and deploy again. Speech-to-text has no language or model setting: it is Deepgram Flux, English.

## Model request

Every request the agent sends to Telnyx Inference has this shape (messages and tools omitted):

```json
{
  "model": "moonshotai/Kimi-K2.6",
  "stream": true,
  "enable_thinking": false
}
```

Without `enable_thinking: false`, Kimi-K2.6 reasons before its first word, which a caller hears as silence.

## CLI verbs

| Verb | Purpose |
|------|---------|
| `telnyx-acp validate` | Check `agent.json`; every problem names the field and the fix |
| `telnyx-acp add phone <E.164>` / `remove phone <E.164>` | Edit the numbers the agent answers on (applied on the next `deploy`) |
| `telnyx-acp set voice.<knob> <value>` | Change one `voice` setting |
| `telnyx-acp deploy [--dry-run] [--yes]` | Generate `.telnyx/`, bundle `src/index.ts`, ship it, wire numbers and webhooks |
| `telnyx-acp status` | Function state, revision, numbers, webhook health |
| `telnyx-acp logs [--since <dur>] [--tail]` | One JSON line per runtime event |
| `telnyx-acp versions acp-voice-intake-agent` | Revisions, newest first |
| `telnyx-acp delete acp-voice-intake-agent` | Remove the function, actor type, and the Call Control application `deploy` created; local files stay |

## Log lines worth reading

| Line | Fields |
|------|--------|
| `voiceWake` | `ok` or `timeout`, and how long the instance took to start while the phone rang |
| `voiceCall` | `streaming.started`, `streaming.failed` (with the platform's reason), `call.hangup` |
| `voiceTurn` | `outcome`, `transcript`, `toFirstAudioMs`, and `ms` per stage: `endOfTurn`, `firstToken`, `synthesisRequested`, `synthesisFirstAudio`, `firstAudio` |
| `modelStream` | `toHeadersMs` and `toFirstDeltaMs` for each model request |
