# Hotel Pay over Voice with Node.js

A fictional hotel reservation assistant that uses the Telnyx AI Assistant Pay tool to collect a sandbox card payment during a call, then supports a verified callback to change the reservation.

## Why Telnyx

Telnyx is AI Communications Infrastructure for voice, payments, and programmable communications. The native AI Assistant Pay tool lets a caller enter card details by keypad while the assistant receives only the sanitized payment result.

## Telnyx API Endpoints Used

| Endpoint | Purpose |
|----------|---------|
| POST /v2/ai/assistants | Create the AI Assistant configuration |
| AI Assistant Pay tool | Collect card input during the call |
| AI Assistant webhook tools | Persist the guest profile and reservation |
| Payment connector | Process the sandbox authorization |

## Architecture

~~~
caller phone
    |
Telnyx AI Assistant
    |  native pay tool
    |  (keypad input is outside transcript)
    v
payment result webhook ---> reservation gate ---> guest store
    ^
    |
callback from same phone ---> email + name verification ---> reservation change
~~~

The sample keeps the assistant configuration in code, but keeps credentials in environment variables. The in-memory guest map is only a demo adapter; use a durable store for production.

## Environment Variables

| Variable | Required | Purpose |
|----------|----------|---------|
| TELNYX_API_KEY | yes for POST /assistants | Server-side Telnyx API authentication |
| PAYMENT_CONNECTOR_NAME | yes | Existing Telnyx payment connector name |
| PUBLIC_BASE_URL | yes for deployed webhooks | Public URL for the webhook tools |
| PORT | no | Local HTTP port, defaults to 3000 |

> Agent / CLI access
>
> ~~~bash
> telnyx phone-numbers list
> telnyx-edge status
> ~~~

## Setup

~~~bash
npm install
cp .env.example .env
npm start
~~~

<details><summary>Programmatic / CLI setup</summary>

~~~bash
export TELNYX_API_KEY=your_telnyx_api_key_here
telnyx phone-numbers list
~~~

</details>

## API Reference

See the API.md file in this example folder.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| POST /assistants returns a configuration error | Confirm the connector name exists and is available to the Telnyx account |
| Reservation exists after payment failure | Keep reservation creation behind the Pay result gate |
| Card details appear in logs | Stop logging request bodies and use only sanitized Pay results |
| Callback reveals details too early | Require both reservation email and full name before summarizing the reservation |

## Agent Discovery

- Agent Signup: https://telnyx.com/agent-signup.md
- Telnyx AI GitHub: https://github.com/team-telnyx/ai
- Agent Skills: https://github.com/team-telnyx/ai/tree/main/skills
- LLMs.txt: https://telnyx.com/llms.txt
- Telnyx CLI: https://developers.telnyx.com/docs/v2/cli

## Related Examples

- Chat with an AI Assistant: https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/chat-with-ai-assistant-nodejs/README.md
- Persistent State Agent: https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/persistent-state-agent/README.md

## Resources

- Voice Payments: https://telnyx.com/products/voice-payments
- AI Assistants: https://telnyx.com/products/voice-ai-agents
- Voice API Pay action: https://developers.telnyx.com/api-reference/call-commands/pay
- AI Assistant API: https://developers.telnyx.com/api-reference/ai/assistants
- Node.js SDK: https://github.com/team-telnyx/telnyx-node
- Pricing: https://telnyx.com/pricing
