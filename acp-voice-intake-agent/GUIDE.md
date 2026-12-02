# GUIDE — Run a GP surgery phone intake agent on the Telnyx Agents SDK

This walkthrough takes a scripted phone intake from a prompt to a number that answers calls, on the Agent Control Plane. The Agent Control Plane is in **beta**; behavior can change between releases (see [limitations](https://developers.telnyx.com/docs/agents/beta-limitations)).

> **Demo only.** Meadowbank Surgery is fictional, and the screening questions are illustrative. Do not use this agent to triage real patients.

## What you are building

Meadowbank Surgery's main line is answered by Sam. A caller says why they are calling ("back pain"), and Sam works through a fixed intake, one question at a time:

1. Name, then the surname spelled out
2. Date of birth, then postcode (the demo always asks for the postcode to confirm the record)
3. A first emergency screen: high temperature, tenderness over the spine, vomiting
4. A second screen: incontinence, numbness, dizziness, clamminess, faintness, shortness of breath, and whether an injury caused it
5. How long ago it started, and whether it came on suddenly or gradually
6. A spoken summary, then "Goodbye"

If the caller reports a red-flag symptom, Sam says the request will be flagged for urgent clinical review and goes to the summary.

## Prerequisites

- Node.js ≥ 22.13, and [`telnyx-edge`](https://developers.telnyx.com/docs/edge-compute/quickstart) ≥ 0.5.7 on your `PATH`
- `npm install -g @telnyx/acp`
- A Telnyx account: sign in with `telnyx-acp login`, or set `TELNYX_API_KEY` for scripts and CI
- One voice-enabled phone number in the account (`telnyx-acp numbers`)

## Step 1 — Read the agent

**`agent.json`** names the agent, says it is the code kind with its class in `src/index.ts`, picks the model, and holds the `voice` block: the greeting, the end-of-turn settings, and the Ultra voice.

**`src/index.ts`** has three parts:

- `spec`: the model, the intake script (`instructions`) and the `voice` block. The script asks for short spoken sentences, one question at a time, and gives Sam the exact wording for each step, so every call follows the same order.
- `completionsWithoutThinking`: wraps the platform's model client and adds `enable_thinking: false` to every request.
- `AcpVoiceIntakeAgent`: the managed voice loop from `defineManagedVoiceAgent`, given that client.

## Step 2 — Why this is the code kind

Kimi-K2.6 is a reasoning model. Left alone, it thinks before its first word, and on a call the caller hears that as silence. In our tests a single turn waited 3 to 27 seconds; the agent's filler line ("One moment") played and then nothing followed.

`agent.json` has no setting for thinking. A configuration-kind project becomes code with:

```bash
telnyx-acp export acp-voice-intake-agent
```

`export` writes the same managed loop into `src/index.ts` as a file you own; the first deploy after it behaves exactly like the one before. The only change made afterwards is the second argument to `defineManagedVoiceAgent`:

```ts
export class AcpVoiceIntakeAgent extends defineManagedVoiceAgent(spec, {
  completions: (env) => completionsWithoutThinking(env),
}) {}
```

If you would rather stay on the configuration kind, pick a model that does not reason, such as `meta-llama/Llama-3.3-70B-Instruct`.

## Step 3 — Install and validate

```bash
cd acp-voice-intake-agent
npm install
telnyx-acp validate
```

`npm install` gives `src/index.ts` the `@telnyx/acp/managed` import it needs when the agent is bundled.

## Step 4 — Deploy and call

Phone calls only reach a deployed agent:

```bash
telnyx-acp add phone +15550001234
telnyx-acp deploy --dry-run
telnyx-acp deploy
```

`deploy` creates a Call Control application, points the number at it, and points its webhook at the agent. Call the number and run the intake. The first call after a deploy can take several seconds to connect while the agent starts, so place one short call before a demo.

## Step 5 — Measure the turns

```bash
telnyx-acp logs --since 10m | grep voiceTurn
```

Each `voiceTurn` line carries the caller's words as transcribed and the milliseconds from the end of the caller's turn to the model's first token, to the first synthesized audio, and to the first audio sent (`toFirstAudioMs`).

On a test call from a US number in December 2026, all nine turns of the intake completed, and the median time from the caller falling silent to the agent's first audio was about 1.7 seconds, measured on the call recording.

## Step 6 — Change the script

Edit `instructions` in `spec`, or change a voice setting:

```bash
telnyx-acp set voice.tts.voice Telnyx.Ultra.<another-voice-uuid>
telnyx-acp deploy
```

Ultra voices are addressed by UUID; list them with the [text-to-speech voices API](https://developers.telnyx.com/api-reference/text-to-speech-commands/list-available-voices).

## Step 7 — Clean up

```bash
telnyx-acp delete acp-voice-intake-agent
```

This removes the function, the actor type and the Call Control application `deploy` created, and returns the number to where it was. Local files stay.

## Limits to know

- **No hang-up or transfer from the script.** After "Goodbye," the call stays open until the caller hangs up. The runtime's call object can hang up, transfer and record, but this example does not use it.
- **Speech-to-text is Deepgram Flux in English.** There is no language or model setting.
- **No region pinning.** Edge Compute chooses where the agent runs.
