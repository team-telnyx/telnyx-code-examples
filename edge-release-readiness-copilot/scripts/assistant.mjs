// The voice assistant for talking about a briefing (src/talk.ts): created or
// updated by `npm run deploy`, found by its name. Its tools are client-side:
// the run page answers them with the page's signed token.

import { telnyx } from "./lib.mjs";
import { DEFAULT_GREETING, TALK_ASSISTANT_NAME, TALK_INSTRUCTIONS } from "../src/talk-instructions.ts";

/** A Telnyx stock voice; set TALK_VOICE in .env to use another (Provider.Model.Voice). */
const DEFAULT_VOICE = "Telnyx.Ultra.f786b574-daa5-4673-aa0c-cbe3e8534c02";
/** The voice assistant's model (see MODELS.voice in src/types.ts). */
const MODEL = "zai-org/GLM-5.3-Flash";

const clientTool = (name, description, properties = {}, required = []) => ({
  type: "client_side_tool",
  client_side_tool: { name, description, parameters: { type: "object", properties, required } },
});

const finding = { type: "string", description: "The finding's id from get_run (never say it aloud)." };

export function assistantConfig(env) {
  return {
    name: TALK_ASSISTANT_NAME,
    description: "Talks with a developer about an open-source release briefing (Release Readiness Copilot).",
    model: MODEL,
    instructions: TALK_INSTRUCTIONS,
    // X-Greeting and X-Release headers from the run page become these variables.
    greeting: "{{greeting}}",
    dynamic_variables: { greeting: DEFAULT_GREETING, release: "this release" },
    voice_settings: { voice: env.TALK_VOICE || DEFAULT_VOICE },
    transcription: { model: "deepgram/flux", language: "en" },
    enabled_features: ["telephony"],
    telephony_settings: { supports_unauthenticated_web_calls: true, time_limit_secs: 1200, user_idle_timeout_secs: 120 },
    tools: [
      { type: "hangup", hangup: { description: "Hang up after saying goodbye, when the listener is done." } },
      clientTool("get_run", "The briefing being discussed: the release summary, counts, and the changes, impacts and open questions (id, area, title, detail, source). Instant."),
      clientTool("show_finding", "Show the finding you're now talking about on the listener's screen. Call it (silently, it's instant) whenever you move to a finding.", { finding }, ["finding"]),
      clientTool("read_source", "Read a finding's source page (PR, issue or doc) and get notes to discuss it from. Takes a few seconds: say you're reading it first.", {
        finding,
        focus: { type: "string", description: "The listener's question about the source, if any." },
      }, ["finding"]),
      clientTool("search_web", "Search the web for questions the briefing doesn't answer. Returns titles, sources and excerpts. Use sparingly: limited per day.", {
        query: { type: "string", description: "A specific search query." },
      }, ["query"]),
      clientTool("record_feedback", "Record the listener's feedback on a finding: up when it's right or useful, down when it isn't relevant, correction with a comment when they say what's off.", {
        finding,
        vote: { type: "string", enum: ["up", "down", "correction"] },
        comment: { type: "string", description: "Their correction or reason, if any." },
      }, ["finding", "vote"]),
    ],
  };
}

/** Create the assistant, or update the one with our name; returns its id. */
export async function ensureTalkAssistant(env) {
  const list = await telnyx(env, "GET", "/ai/assistants");
  const found = (list.data ?? []).find((a) => a.name === TALK_ASSISTANT_NAME);
  const config = assistantConfig(env);
  if (found) {
    await telnyx(env, "POST", `/ai/assistants/${found.id}`, config);
    return { id: found.id, created: false };
  }
  const created = await telnyx(env, "POST", "/ai/assistants", config);
  return { id: created.id ?? created.data?.id, created: true };
}
