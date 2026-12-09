// gate-ledger setup — provisions the demo on the account, for real.
//
//   1. Resolves a WireGuard Interface (reuses WIREGUARD_INTERFACE_ID, or the
//      first provisioned one on the account; never creates one on its own —
//      interfaces carry a $10/month recurring charge).
//   2. Creates an Agent Gateway instance (or reuses AGENT_GATEWAY_INSTANCE_ID)
//      and waits for it to reach `ready`.
//   3. Issues two keys: `support` (small max_budget — this is the key the demo
//      drives to WARN_PCT and then into a 422 budget_exceeded) and `staging`
//      (blocked via PATCH /keys/{key_id} — the compliance-hold key).
//   4. Saves everything to .gate-ledger-demo.json (gitignored — key values are
//      shown in the API response only) and adopts the ledger if WORKER_URL is
//      set. It also stamps AGENT_GATEWAY_INSTANCE_ID into telnyx.toml so the
//      deployed desk reads the right actor.
//
//   npm run setup
//
// The ledger only reads the gateway — this script is the only piece that
// mutates anything, and it never issues completions (that is the driver's job).

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadDotEnv, say, sleep, telnyx } from "./lib";

const NETWORK_STUB_NOTE = `no provisioned WireGuard Interface found.
  create one (it carries a \$10/month recurring charge), then re-run:
    telnyx-edge network create gate-ledger-demo
    telnyx-edge network interface create gate-ledger-demo --region ashburn-va --wait
  or set WIREGUARD_INTERFACE_ID in .env to an existing interface.`;

interface Gateway {
  id: string;
  name: string;
  status: string;
  gateway_url: string | null;
  wireguard_interface_id: string;
  network_id: string;
  created_at: string;
}

interface GatewayKey {
  id: string;
  key?: string;
  name?: string;
  max_budget?: number | null;
  budget_resets_every?: string | null;
  spend?: number;
  budget_resets_at?: string | null;
  blocked?: boolean;
}

function loadDemoFile(): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(new URL("../.gate-ledger-demo.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
}

function stampTelnyxToml(instanceId: string): boolean {
  const tomlPath = new URL("../telnyx.toml", import.meta.url);
  if (!existsSync(tomlPath)) return false;
  let toml = readFileSync(tomlPath, "utf8");
  const line = `AGENT_GATEWAY_INSTANCE_ID = "${instanceId}"`;
  if (/^AGENT_GATEWAY_INSTANCE_ID\s*=/m.test(toml)) {
    toml = toml.replace(/^AGENT_GATEWAY_INSTANCE_ID\s*=.*$/m, line);
  } else if (/\[env_vars\]/.test(toml)) {
    toml = toml.replace(/\[env_vars\]/, `[env_vars]\n${line}`);
  } else {
    toml += `\n[env_vars]\n${line}\n`;
  }
  const sqldbId = process.env.SQLDB_NAMESPACE_ID;
  if (sqldbId && /<sqldb-namespace-uuid>/.test(toml)) {
    toml = toml.replace("<sqldb-namespace-uuid>", sqldbId);
    console.log(`stamped SQLDB_NAMESPACE_ID into telnyx.toml ([storage.sqldb.LEDGER_DB].id)`);
  }
  writeFileSync(tomlPath, toml);
  return true;
}

async function resolveInterface(): Promise<string> {
  const fromEnv = process.env.WIREGUARD_INTERFACE_ID;
  if (fromEnv) {
    say(`using WIREGUARD_INTERFACE_ID from .env: ${fromEnv}`);
    return fromEnv;
  }
  const res = await fetch(`${process.env.TELNYX_API_BASE || "https://api.telnyx.com/v2"}/wireguard_interfaces`, {
    headers: { Authorization: `Bearer ${process.env.TELNYX_API_KEY}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`GET /wireguard_interfaces -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const list = (await res.json()).data as Array<{ id: string; name: string; status: string; region_code?: string }>;
  const ready = list.filter((i) => i.status === "provisioned");
  if (ready.length === 0) throw new Error(NETWORK_STUB_NOTE);
  const iface = ready[0];
  say(`reusing provisioned WireGuard Interface: ${iface.name} (${iface.id}) in ${iface.region_code ?? "?"}`);
  say(`  (set WIREGUARD_INTERFACE_ID in .env to pick a different one)`);
  return iface.id;
}

async function createGateway(ifaceId: string): Promise<Gateway> {
  const name = `gate-ledger-demo-${Date.now().toString(36)}`;
  say(`creating Agent Gateway instance "${name}" on interface ${ifaceId} ...`);
  const gw = await telnyx<Gateway>("POST", "/agent_gateways", { name, wireguard_interface_id: ifaceId });
  say(`  instance ${gw.id} status=${gw.status} — waiting for ready (pending -> provisioning -> ready)`);
  const deadline = Date.now() + 10 * 60 * 1000;
  let current = gw.status;
  while (current !== "ready" && current !== "failed") {
    if (Date.now() > deadline) throw new Error(`gateway ${gw.id} still ${current} after 10m`);
    await sleep(10_000);
    current = (await telnyx<Gateway>("GET", `/agent_gateways/${gw.id}`)).status;
    say(`  status: ${current}`);
  }
  if (current === "failed") throw new Error(`gateway ${gw.id} failed to provision`);
  const done = await telnyx<Gateway>("GET", `/agent_gateways/${gw.id}`);
  return done;
}

async function createKey(gatewayId: string, body: Record<string, unknown>): Promise<GatewayKey> {
  const key = await telnyx<GatewayKey>("POST", `/agent_gateways/${gatewayId}/keys`, body);
  if (key.key === undefined) throw new Error(`key ${body.name} came back without its value — aborting (it is shown on create only)`);
  return key;
}

async function main(): Promise<void> {
  loadDotEnv();
  console.log("Gate Ledger — demo setup (live account, no mocks)");
  const budget = Number(process.env.SUPPORT_BUDGET_USD ?? 0.02);
  const reused = loadDemoFile();

  // 1. WireGuard Interface (reuse; never create — cost)
  const ifaceId = process.env.WIREGUARD_INTERFACE_ID ?? ((reused?.wireguard_interface_id as string) || (await resolveInterface()));

  // 2. Gateway instance
  let gw: Gateway;
  const existingId = process.env.AGENT_GATEWAY_INSTANCE_ID ?? (reused?.id as string | undefined);
  if (existingId) {
    gw = await telnyx<Gateway>("GET", `/agent_gateways/${existingId}`);
    say(`reusing instance ${gw.id} (status=${gw.status}, created ${gw.created_at})`);
    if (gw.created_at < "2026-10-29") {
      say(`  ⚠ created before 2026-10-29: budgets enforce only on newer instances (AIPLAT-1630) — prefer a fresh one`);
    }
    if (gw.status !== "ready") throw new Error(`instance ${gw.id} is ${gw.status}, not ready`);
  } else {
    gw = await createGateway(ifaceId);
  }

  // 3. Keys
  say(`issuing the support key (max_budget=$${budget}, budget_resets_every=30d) ...`);
  const support = await createKey(gw.id, { name: "support", max_budget: budget, budget_resets_every: "30d" });
  say(`  support   id=${support.id.slice(0, 12)}… value saved to .gate-ledger-demo.json (shown once by the API)`);
  say(`issuing the staging key and blocking it via PATCH /keys/{key_id} {blocked:true} ...`);
  const staging = await createKey(gw.id, { name: "staging", max_budget: budget, budget_resets_every: "30d" });
  await telnyx("PATCH", `/agent_gateways/${gw.id}/keys/${staging.id}`, { blocked: true });
  say(`  staging   id=${staging.id.slice(0, 12)}… blocked=true`);

  // 4. Persist + stamp + adopt
  const state = {
    id: gw.id,
    name: gw.name,
    wireguard_interface_id: gw.wireguard_interface_id,
    gateway_url: gw.gateway_url,
    support_key_id: support.id,
    support_key_value: support.key,
    staging_key_id: staging.id,
    staging_key_value: staging.key,
    support_budget_usd: budget,
    warn_pct: Number(process.env.WARN_PCT ?? 80),
    block_ttl: Number(process.env.BLOCK_TTL ?? 60),
    created_at: new Date().toISOString(),
  };
  writeFileSync(new URL("../.gate-ledger-demo.json", import.meta.url), JSON.stringify(state, null, 2) + "\n");
  say(`saved .gate-ledger-demo.json (gitignored — contains both key values)`);

  if (stampTelnyxToml(gw.id)) say(`stamped AGENT_GATEWAY_INSTANCE_ID into telnyx.toml — redeploy with: npm run deploy`);

  const worker = process.env.WORKER_URL;
  if (worker) {
    const res = await fetch(`${worker.replace(/\/$/, "")}/adopt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instanceId: gw.id }),
    });
    const body = await res.text();
    say(`adopted via ${worker}/adopt -> ${res.status} ${body}`);
  } else {
    say(`next: deploy, then adopt (the actor is born here, not on a route):`);
    say(`  telnyx-edge ship`);
    say(`  curl -X POST https://<your-worker-host>/adopt -H 'content-type: application/json' -d '{"instanceId":"${gw.id}"}'`);
    say(`  (set WORKER_URL in .env and re-run npm run setup to adopt automatically)`);
  }

  say(`done. then: npm run driver   # generate the traffic — warn → 422 → one post-grace staging call`);
}

main().catch((err: Error) => {
  console.error(`\nsetup failed: ${err.message}`);
  appendFileSync(new URL("../setup.log", import.meta.url), `${new Date().toISOString()} ${err.message}\n`);
  process.exit(1);
});
