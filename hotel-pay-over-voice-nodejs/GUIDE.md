# Guide: hotel Pay over Voice

## 1. Configure the environment

Copy .env.example to .env, then set a Telnyx API key, a payment connector name, and a public base URL.

## 2. Inspect the assistant configuration

Start the server and open /assistant-config. The important part is the native tool:

~~~json
{
  "type": "pay",
  "pay": {
    "connector_name": "your_payment_connector_name",
    "currency": "USD",
    "payment_method": "credit-card"
  }
}
~~~

## 3. Create the assistant

Call POST /assistants. Assign a Telnyx phone number to the assistant's TeXML application through Mission Control or the Telnyx API.

## 4. Demonstrate the first call

The assistant collects the guest details and confirms the reservation dates. Before payment it explains that the caller will enter the card on the keypad through Telnyx Pay over Voice. The assistant invokes pay only after the caller agrees.

The reservation webhook must run only after the Pay tool returns success or authorized.

## 5. Demonstrate the callback

On a later call, use the caller's phone context to look up the guest. Ask for the reservation email and full name before revealing the reservation. Then invoke the reservation webhook with action: change and the updated dates.

The in-memory map here is intentionally a small demonstration adapter. Replace it with a durable store or a per-caller actor before production.

## Security notes

- Never log card digits, expiration, CVV, PIN, or unmasked payment payloads.
- Use the Telnyx Pay tool so keypad entry is outside the assistant transcript.
- Treat payment status as the only input needed to gate reservation creation.
- Use a sandbox connector for testing.
