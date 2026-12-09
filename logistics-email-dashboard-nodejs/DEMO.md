# Demo Script: Logistics Email Dashboard

The narrated run-through for the YouTube recording. Target: ~5 minutes. Click-by-click + what the audience sees at each step. Focus: Telnyx Email API for high-volume transactional logistics notifications.

## Before recording

1. `npm install && TO_EMAIL=harpreet@telnyx.com PORT=3001 node server.js`
2. Open `http://localhost:3001` in a fresh tab at full width (1280×800 or larger)
3. Confirm the dashboard loads in **Demo Mode** with pre-seeded 24-hour data
4. Confirm **Live Mode** button is enabled (green dot, not grayed out) — means API key is working
5. Have your email client open in a second window to show real email delivery

---

## Act 1 — The dashboard at a glance (30 sec)

**Screen:** Dashboard at `/`, Demo Mode active. All 8 KPI cards populated, volume chart showing 24 hours.

**Say:** *"This is ShipTrack — a logistics email analytics dashboard built on the Telnyx Email API. It tracks every transactional email a shipping platform sends: confirmations, tracking updates, out-for-delivery alerts, delivery notifications, delay alerts, and exceptions."*

**Point out:** the 8 KPI cards across the top.

**Say:** *"At a glance: total emails sent, active shipments, delivery rate, open rate, click rate, bounce rate, average delivery time, and failures. This is 24 hours of simulated logistics traffic — about a thousand shipments, three thousand emails."*

> Talking point: *"Every email platform shows you open rates. Telnyx gives you per-message event tracking — sent, delivered, opened, clicked, bounced — via webhooks or polling. That's how we build a dashboard like this with no third-party analytics."*

## Act 2 — Volume and notification types (30 sec)

**Scroll:** down to the Email Volume chart and Delivery Rate by Type.

**Say:** *"The volume chart shows hourly email throughput. Below that, delivery rate by notification type. Confirmations, tracking updates, out-for-delivery — each type has different engagement patterns. Confirmations get opened the most; delay alerts get clicked because customers want to know what's happening."*

**Point out:** the Notification Type Breakdown table.

**Say:** *"The table breaks it down: sent, delivered, opened, clicked, with delivery and open rates per type. This is the kind of granularity you need when you're sending millions of transactional emails — you need to know which notification types are landing and which aren't."*

> Talking point: *"Telnyx Email API supports open tracking and click tracking out of the box — you enable it in the batch send call and the events flow back automatically."*

## Act 3 — Carrier performance (20 sec)

**Scroll:** to the Carrier Performance cards.

**Say:** *"Each carrier — FedEx, UPS, DHL, USPS — has its own performance card. You can see how many shipments each handles, how many emails were sent, and the delivery rate. If one carrier's emails are bouncing more than others, you spot it here."*

## Act 4 — Live event feed (20 sec)

**Scroll:** to the Live Event Feed.

**Say:** *"Every email event streams in real time via Server-Sent Events. You can filter by notification type or event type. This is what your ops team watches — if bounces start spiking, they see it here before it hits the KPIs."*

## Act 5 — Simulation controls (30 sec)

**Scroll:** back up to the control bar.

**Say:** *"In demo mode, you can simulate traffic. Let me generate 100 shipments with the delay spike scenario."*

**Click:** Set count to `100`, scenario to **Delay Spike**, click **Simulate**.

**Audience sees:** KPIs animate upward, volume chart grows a new bar, event feed starts streaming events. Bounce rate ticks up slightly.

**Say:** *"A hundred shipments, each generating two to four notification emails. The delay spike scenario pushes 40% of emails to delay alerts — some exceptions bounce. Watch the bounce rate climb. In production, this is where your alerting rules would fire."*

> Talking point: *"The Telnyx batch send endpoint handles up to 1,000 messages per call. For a logistics platform sending millions of emails, you're making thousands of API calls, not millions. That's the efficiency of batch."*

## Act 6 — Switch to Live Mode (45 sec)

**Say:** *"Now let's send real emails. Everything so far was simulated. Watch what happens when I switch to Live Mode."*

**Click:** **Live Mode** button in the header.

**Audience sees:** Dashboard goes to zero — clean slate. The control bar switches from simulation controls to the live send panel. The "From" address shows the provisioned Telnyx inbox.

**Say:** *"Live mode shows only real data. The server auto-provisioned an email inbox on startup using the Telnyx Email Inboxes API — one API call, no DNS configuration, no MX records. That inbox address is our sender."*

> Talking point: *"Telnyx shared_inbound inboxes let you start sending immediately. No domain verification wait, no DKIM setup for testing. When you're ready for production, you bring your own domain."*

## Act 7 — Send real emails (60 sec)

**Say:** *"Let me send 5 real shipment notification emails."*

**Click:** Set count to `5`, click **Send Real Emails**.

**Audience sees:** Button shows "Sending...", then a green result: "5 sent". Toast confirms delivery.

**Say:** *"Five real emails just went out through the Telnyx Email API — batch send with open and click tracking enabled. Each one is a fully rendered HTML shipment notification with tracking number, carrier, route, and a tracking link."*

**Switch:** to your email client.

**Audience sees:** 5 emails from ShipTrack Notifications in harpreet@telnyx.com inbox. Each has a different shipment — different carrier, different tracking number, different route.

**Say:** *"And here they are in my inbox. Real emails, real tracking numbers, real HTML templates. This is what your customers see when their package ships."*

**Open:** one of the emails.

**Say:** *"Full branded notification — shipment confirmed, tracking number, carrier, origin to destination, estimated delivery, and a track shipment button with click tracking. When I click that link, the Telnyx Email API fires a click event back to my dashboard."*

> Talking point: *"The Telnyx Email API isn't just a pipe — it's infrastructure. Per-message tracking, batch sends, webhook events, and inbox provisioning, all from one API. No separate analytics vendor, no separate inbox provider."*

## Act 8 — Switch back to Demo Mode (15 sec)

**Click:** **Demo Mode** button.

**Audience sees:** Dashboard instantly repopulates with the full 24 hours of simulated data. The simulation controls return.

**Say:** *"And I'm back to the full demo dataset. Demo mode and live mode are completely separate — different data, same dashboard. You can demo without credentials, then flip to live when you're ready."*

## Act 9 — Outro (30 sec)

**Say:** *"That's the Telnyx Email API powering a logistics notification platform. One API key, one batch endpoint for high-volume sends, real-time event tracking for every message, and inbox provisioning with zero DNS setup."*

**Say:** *"The same architecture scales from a small retailer sending hundreds of shipping emails to a global logistics platform processing millions. Clone the repo, run `npm start`, and you have this dashboard on your machine in under a minute — no Telnyx credentials needed for demo mode."*

> Talking point: *"Telnyx is AI Communications Infrastructure. Email is one piece — the same platform gives you voice, SMS, fax, SIP trunking, IoT SIM cards, and AI assistants. One account, one API key, one billing relationship."*

---

## Total runtime: ~4 minutes 40 seconds

## Telnyx products highlighted

| Product | How it appears in the demo |
|---------|---------------------------|
| **Email API** | Batch send, per-message event tracking (sent/delivered/opened/clicked/bounced), HTML email rendering |
| **Email Inboxes** | Auto-provisioned shared_inbound inbox on startup — no DNS/MX configuration |
| **Webhooks** | Real-time delivery events streaming to the live feed via SSE |
| **Batch Send** | Up to 1,000 messages per API call — efficient high-volume sending |

## Cross-sell talking points (use if time allows)

- **Voice AI**: *"Telnyx Voice AI can call your customer when a package is delayed — same platform, same API key."*
- **SMS API**: *"Add SMS delivery alerts alongside email — the Telnyx SMS API is the same batch pattern."*
- **AI Assistants**: *"Plug a Telnyx AI Assistant into your support line — it can look up shipment status, read tracking events, and answer 'where's my package?' calls without a human."*
- **SIP Trunking**: *"Your logistics call center runs on Telnyx SIP trunks — same network that's delivering these emails."*

## If the demo breaks

- **Live Mode button disabled**: API key isn't set. Restart with `TELNYX_API_KEY=... node server.js`.
- **Emails not arriving**: Check `TO_EMAIL` is set. Default sends to the provisioned inbox address (not useful for showing delivery).
- **Dashboard empty after mode switch**: Hard refresh (`Cmd+Shift+R`) — could be a cached `index.html`.
- **"Batch API error"**: Check the API key is valid and has email permissions. The error detail is in the toast.
