# API Reference

## GET /health

Returns:

~~~json
{ "status": "ok" }
~~~

## GET /assistant-config

Returns the sanitized AI Assistant configuration, including the native pay tool and webhook tools.

## POST /assistants

Creates an AI Assistant using TELNYX_API_KEY. The API key is read from the environment and is never returned.

## POST /tools/guest-profile

Request:

~~~json
{
  "caller_phone": "+15551234567",
  "name": "maya rodriguez",
  "email": "maya@example.com"
}
~~~

## POST /tools/reservation

Create after successful payment:

~~~json
{
  "caller_phone": "+15551234567",
  "action": "create",
  "check_in": "2027-05-14",
  "check_out": "2027-05-17",
  "room_type": "king room",
  "payment_status": "authorized"
}
~~~

Change an existing reservation:

~~~json
{
  "caller_phone": "+15551234567",
  "action": "change",
  "confirmation": "DEMO-12345",
  "check_in": "2027-05-12",
  "check_out": "2027-05-16"
}
~~~

## POST /webhooks/payment

Accepts only sanitized payment outcome fields such as status and charge_id. Card numbers must never be sent to or persisted by this application.
