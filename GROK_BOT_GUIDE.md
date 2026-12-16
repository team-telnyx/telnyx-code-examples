# Build a Voice Agent on Telnyx with Grok — No Code, No Deployment

> **Who this is for:** anyone with a Grok account and a Telnyx account. You paste **one prompt**, answer **two questions**, take **one phone call** — and you have a live, tool-using voice agent on its own phone number. There is nothing to clone, install, or deploy.
>
> The Telnyx MCP connector lets Grok do everything in-chat: create the assistant, search and buy a number, route the number to the assistant, and place the test call.

---

## You will end up with

| Item | Example |
|---|---|
| A Voice AI assistant (with a working tool, if you use Prompt B) | "Alpha Insurance Claims" — takes claims over the phone |
| A dedicated phone number routed to it | `+1 8XX XXX XXXX` |
| Proof the tool fired *(Prompt B only)* | The claim JSON appears in your webhook receiver while you're on the call |

**Total cost:** one phone number (~$1/month) plus normal call/assistant usage rates ([telnyx.com/pricing](https://telnyx.com/pricing)). The guide makes the bot show you the price before you buy.

## One-time setup (already done)

Add the Telnyx MCP connector to Grok and authenticate with your API key:

- **Server URL:** `https://api.telnyx.com/v2/mcp`
- **Transport:** Streamable HTTP · **Auth:** `Authorization: Bearer <TELNYX_API_KEY>` (paste the key into the connector's auth field once — never into chat)

---

## Step 1 — Give the agent something to *do* (2 minutes, once per week)

A voice agent that only talks is a phone tree. The demo gets good when the agent **does** something — calls a tool mid-conversation and you watch it happen. The easiest way to see that is a throwaway webhook receiver:

1. Open [webhook.site](https://webhook.site) — no signup needed.
2. Copy the unique URL it generates (e.g. `https://webhook.site/abc123…`). Keep the tab open — bookmark it.
3. When the agent "files a claim," the JSON appears here live, while you're still on the call.

**You reuse this URL for every demo.** All your demo agents' tools can point at the same URL — every claim they file piles into the same inbox. One caveat: free webhook.site URLs expire after 7 days (and cap at ~100 requests), so re-generate the URL weekly. When it expires, make a new URL and have Grok update the assistant's tool to the new one — or just re-run the build prompt.

> Prefer no third-party site at all? Telnyx records tool activity natively: every conversation's timeline (Portal → AI Assistants → Conversations, or the connector's `get_conversation_timeline`) shows which tools the agent called and when. You just won't see the JSON payload live like you do in webhook.site.

> Already have an endpoint that accepts a POST? Use that instead — the prompt just needs a URL.

---

## Step 2 — Paste the prompt into a new Grok chat

**Prompt A — agent + number, no tools (the minimal demo):**

```
Using the Telnyx MCP tools, build and test a voice agent for me. Rules: before any
API call, find the exact endpoint with list_api_endpoints and get_api_endpoint_schema
— never guess parameters. Never print or store my API key anywhere. Ask me before
anything that costs money or changes routing. If a step fails twice, stop and tell me.

1. Check my account balance and tell me what's available. Warn me if it's under $5.
2. Create an AI Assistant named "Alpha Insurance Claims" that:
   - Greets callers as Alpha Insurance's claims line
   - Conversationally collects: full name, policy number, auto or home claim,
     incident date, location, what happened, and whether anyone was injured
   - Reads everything back and confirms with the caller
   - Summarizes the claim, says goodbye, and ends the call politely
3. Search Telnyx for available US phone numbers with voice capability. Show me 3
   candidates with their monthly prices, then STOP and wait for my confirmation
   before buying.
4. After I confirm: buy the number I pick, route it to the assistant, and tell me
   the number in plain text.
5. Ask for my phone number, then place an outbound test call from the new number
   so I can talk to the agent.
```

**Prompt B — add the visible tool (recommended for demos):** paste Prompt A, but replace step 2's last bullet with:

```
   - After confirmation, calls a "file_claim" webhook tool, sending all collected
     details as JSON to: <PASTE-YOUR-WEBHOOK.SITE-URL>
   - Says goodbye and ends the call politely
```

## Step 3 — Answer the bot's three questions

| The bot will ask | You do |
|---|---|
| Your balance / whether to continue | Read it, say yes (or top up first) |
| Which number to buy | Pick one, say "buy it" — this is the only spend |
| Your phone number for the test call | Give it one, then answer the call |

## Step 4 — File a test claim, live

When the agent calls:

1. Say: *"I'd like to file a claim"* and answer its questions (name, policy, auto/home, date, location, what happened, injuries).
2. Listen for the readback — say *"actually, the date was Tuesday"* to see it correct itself.
3. Confirm. The agent calls `file_claim` — **watch the JSON appear in your webhook.site tab** while you're still on the call.
4. Optionally: hang up, dial the new number yourself, and do it again inbound.

**Done** = live number, the agent picks up, and one claim visible in webhook.site.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Bot says it can't find Telnyx tools | Re-check the connector: URL `https://api.telnyx.com/v2/mcp`, transport streamable HTTP, API key set in the auth field. Try a new chat. |
| `401` / `10009 Authentication failed` | The API key in the connector config is empty or revoked. Update it in connector settings — don't paste it into chat. |
| Number purchase fails | Try a different candidate number; some US types need extra verification. |
| Agent answers but doesn't call the tool | Check the tool's webhook URL exactly matches your webhook.site URL; the bot can verify with `get_assistant` (or the assistants GET endpoint). |
| Test call doesn't ring you | Make sure the `From` is the new number and your phone isn't filtering unknown callers. |
| Bot tried to buy without asking | Say "cancel" and start a new chat — the prompt's stop-gate should prevent this; if a client ignores it, don't use that client for purchases. |

## What was tested

- The Telnyx MCP (`https://api.telnyx.com/v2/mcp`) exposes `list_api_endpoints` → `get_api_endpoint_schema` → `invoke_api_endpoint`, so an agent can execute any documented Telnyx operation — including `POST /v2/ai/assistants` (create assistant with tools), number search/purchase, and routing — after discovering each schema. No hardcoded payloads needed.
- Outbound AI calls work via `POST /v2/texml/ai_calls/` with `From`, `To`, `AIAssistantId` (per the [Voice Assistant Quickstart](https://developers.telnyx.com/docs/inference/ai-assistants/no-code-voice-assistant)); the alternate `start_ai_call` path exists on the AI Connector.
- Assistant creation fields verified against the API reference: `name`, `model`, `instructions`, `greeting`, `tools`, `telephony_settings`, `voice_settings`, `transcription`.
- Webhook tools on assistants can be smoke-tested without a phone call via `POST /ai/assistants/{assistant_id}/tools/{tool_id}/test`.

## Links

- Telnyx MCP: [docs](https://developers.telnyx.com/docs/development/mcp/remote-mcp) · server card: [telnyx.com/.well-known/mcp/server-card.json](https://telnyx.com/.well-known/mcp/server-card.json)
- Voice Assistant Quickstart: [developers.telnyx.com/docs/inference/ai-assistants/no-code-voice-assistant](https://developers.telnyx.com/docs/inference/ai-assistants/no-code-voice-assistant)
- Assistant API reference: [developers.telnyx.com/api-reference/assistants](https://developers.telnyx.com/api-reference/assistants)
- Buy a phone number: [developers.telnyx.com/docs/numbers/phone-numbers/buy-phone-number](https://developers.telnyx.com/docs/numbers/phone-numbers/buy-phone-number)
- Pricing: [telnyx.com/pricing](https://telnyx.com/pricing) · Portal: [portal.telnyx.com](https://portal.telnyx.com)
