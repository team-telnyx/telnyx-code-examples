#!/usr/bin/env node
/**
 * Hotel reservation assistant with Telnyx Pay over Voice.
 *
 * The native AI Assistant Pay tool captures keypad input outside the
 * conversation transcript. This sample stores only payment outcomes.
 */

const express = require("express");
require("dotenv").config();

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const BASE_URL = process.env.PUBLIC_BASE_URL || "https://your-public-host.example.com";
const PAYMENT_CONNECTOR_NAME =
  process.env.PAYMENT_CONNECTOR_NAME || "your_payment_connector_name";

const guests = new Map();

const paymentTool = {
  type: "pay",
  pay: {
    connector_name: PAYMENT_CONNECTOR_NAME,
    currency: "USD",
    payment_method: "credit-card",
    description: "hotel reservation authorization",
  },
  timeout_ms: 5000,
};

function reservationTool() {
  return {
    type: "webhook",
    timeout_ms: 5000,
    webhook: {
      name: "create_or_update_reservation",
      description: "create a new reservation or change an existing reservation",
      url: BASE_URL + "/tools/reservation",
      method: "POST",
      body_parameters: {
        type: "object",
        properties: {
          caller_phone: { type: "string", description: "caller phone from call context" },
          action: { type: "string", description: "create or change" },
          confirmation: { type: "string", description: "existing confirmation for changes" },
          check_in: { type: "string", description: "check-in date" },
          check_out: { type: "string", description: "check-out date" },
          room_type: { type: "string", description: "room type" },
          payment_status: { type: "string", description: "authorized after Pay succeeds" },
        },
        required: ["caller_phone", "action"],
      },
    },
  };
}

function guestProfileTool() {
  return {
    type: "webhook",
    timeout_ms: 5000,
    webhook: {
      name: "save_guest_profile",
      description: "save the guest name and email for the caller",
      url: BASE_URL + "/tools/guest-profile",
      method: "POST",
      body_parameters: {
        type: "object",
        properties: {
          caller_phone: { type: "string", description: "caller phone from call context" },
          name: { type: "string", description: "guest full name" },
          email: { type: "string", description: "guest email" },
        },
        required: ["caller_phone", "name", "email"],
      },
    },
  };
}

function assistantConfig() {
  return {
    name: "hotel pay over voice demo",
    greeting: "thanks for calling. are you making a new reservation or changing one?",
    instructions: [
      "you are a hotel front desk reservation assistant.",
      "keep responses short and ask one question at a time.",
      "for returning callers, verify email and full name before revealing reservation details.",
      "for a new reservation, collect the guest name and email before saving the guest profile.",
      "confirm the dates and room type before payment.",
      "before any card input, explain that telnyx secure pay over voice captures keypad input outside the conversation, so the assistant does not hear or store the full card number.",
      "only after the guest agrees, invoke the native pay tool for the reservation authorization.",
      "do not create a reservation before the pay tool returns success or authorized.",
      "after successful payment, create the reservation with payment_status authorized and confirm the booking.",
      "when changing a reservation, preserve the existing confirmation and send both check_in and check_out when either date changes.",
    ].join(" "),
    tools: [paymentTool, guestProfileTool(), reservationTool()],
  };
}

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.get("/assistant-config", (_req, res) => {
  res.json(assistantConfig());
});

app.post("/assistants", async (_req, res) => {
  if (!process.env.TELNYX_API_KEY) {
    return res.status(500).json({ error: "TELNYX_API_KEY is not configured" });
  }

  const response = await fetch("https://api.telnyx.com/v2/ai/assistants", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + process.env.TELNYX_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(assistantConfig()),
  });

  const body = await response.json();
  return res.status(response.status).json(body);
});

app.post("/tools/guest-profile", (req, res) => {
  const { caller_phone: phone, name, email } = req.body || {};
  if (!phone || !name || !email) {
    return res.status(400).json({ error: "caller_phone, name, and email are required" });
  }

  const guest = guests.get(phone) || { phone, reservations: [], events: [] };
  guest.name = name;
  guest.email = email;
  guest.events.push({ label: "guest identified", at: new Date().toISOString() });
  guests.set(phone, guest);
  return res.json({ ok: true, guest_name: name, guest_email: email });
});

app.post("/tools/reservation", (req, res) => {
  const {
    caller_phone: phone,
    action = "create",
    confirmation,
    check_in: checkIn,
    check_out: checkOut,
    room_type: roomType,
    payment_status: paymentStatus,
  } = req.body || {};

  if (!phone || !["create", "change"].includes(action)) {
    return res.status(400).json({ error: "caller_phone and a valid action are required" });
  }

  const guest = guests.get(phone) || { phone, reservations: [], events: [] };
  const existing = guest.reservations.find((item) => item.confirmation === confirmation);

  if (action === "change") {
    if (!existing) return res.status(404).json({ error: "reservation not found" });
    if (checkIn) existing.checkIn = checkIn;
    if (checkOut) existing.checkOut = checkOut;
    if (roomType) existing.roomType = roomType;
    existing.status = "changed";
    guest.events.push({
      label: "reservation changed",
      detail: existing.confirmation,
      at: new Date().toISOString(),
    });
    guests.set(phone, guest);
    return res.json({ ok: true, reservation: existing });
  }

  const reservation = {
    confirmation: confirmation || "DEMO-" + Math.floor(10000 + Math.random() * 90000),
    roomType: roomType || "king room",
    checkIn: checkIn || "",
    checkOut: checkOut || "",
    status: paymentStatus === "authorized" ? "confirmed" : "pending",
    paymentStatus: paymentStatus === "authorized" ? "authorized" : "not_started",
  };
  guest.reservations.unshift(reservation);
  guest.events.push({
    label: "reservation created",
    detail: reservation.confirmation,
    at: new Date().toISOString(),
  });
  guests.set(phone, guest);
  return res.json({ ok: true, reservation });
});

app.post("/webhooks/payment", (req, res) => {
  // Never log or persist card input. Consume only the sanitized Pay result.
  const { caller_phone: phone, status, charge_id: chargeId } = req.body || {};
  if (phone) {
    const guest = guests.get(phone) || { phone, reservations: [], events: [] };
    guest.events.push({
      label: "payment result",
      detail: String(status || "received") + (chargeId ? " · " + chargeId : ""),
      at: new Date().toISOString(),
    });
    guests.set(phone, guest);
  }
  return res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log("hotel pay over voice example listening on http://localhost:" + PORT);
});
