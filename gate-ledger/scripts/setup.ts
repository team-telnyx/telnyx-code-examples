// gate-ledger setup — provisions the demo on the account, for real.
//
//   1. Creates a DEDICATED private network + WireGuard Interface for the demo
//      (`gate-ledger-demo`). Never reuses or touches any existing network on
//      the account. A general-purpose WireGuard Interface is $0/month (per the
//      Telnyx pricing table); only the SIP variant carries an MRC.
//   2. Creates a fresh Agent Gateway instance on that interface (fresh so
//      budget enforcement is active — instances created before 2026-10-29 do
//      not enforce) and waits for `ready`.
//   3. Issues two keys: `support` (small max_budget — the key the demo drives
//      to WARN_PCT and into a 422 budget_exceeded) and `staging` (blocked via
//      PATCH /keys/{key_id} — the compliance-hold key).
//   4. Pushes both key values to the deployed worker as secrets
//      (`telnyx-edge secrets add`) — the key values are shown in the create
//      response only, and are never written to disk or the repo.
//   5. Creates (or reuses) the demo's SQL database for the ledger
//      (`gate-ledger-demo-db`) and stamps its id into telnyx.toml along with
//      AGENT_GATEWAY_INSTANCE_ID and the GATEWAY_NET interface id, saves
//      .gate-ledger-demo.json (ids and budgets only), and adopts the ledger
//      when WORKER_URL is set.
//
//   npm run setup
//
// The ledger only reads the gateway — this script is the only piece that
// provisions anything, and it never issues completions (that is POST /drive's
// job once the worker is deployed).

import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { loadDotEnv, say, sleep, telnyx } from "./lib";

const NETWORK_REGION = process.env.NETWORK_REGION ?? "ashburn-va";
const NETWORK_NAME = "gate-ledger-demo";
const GATEWAY_NAME = "gate-ledger-demo";
const SQLDB_NAME = "gate-ledger-demo-db";
const FUNC_NAME = "gate-ledger";

interface Network {
  id: string;
  name: string;
}
interface Gateway {
  id: string;
  name: string;
  status: string;
  gateway_url: string | null;
  wireguard_interface_id: string;
  created_at: string;
}
interface GatewayKey {
  id: string;
  key?: string;
  name?: string;
  max_budget?: number | null;
  budget_resets_every?: string | null;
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

/** The worker's function identity: reuse what telnyx.toml already has, find the
 * function by name on the account, or scaffold one with `telnyx-edge new-func`. */
function ensureFuncId(): void {
  const tomlPath = new URL("../telnyx.toml", import.meta.url);
  const toml = readFileSync(tomlPath, "utf8");
  if (/\[edge_compute\]/.test(toml)) {
    say(`reusing [edge_compute] identity already in telnyx.toml`);
    return;
  }
  let funcId: string | undefined;
  const listed = execFileSync("telnyx-edge", ["list"], { encoding: "utf8", timeout: 60_000 });
  const row = listed
    .split("\n")
    .map((l) => l.match(/^([0-9a-f-]{36})\s+(\S+)/))
    .find((m) => m && m[2] === FUNC_NAME);
  if (row) {
    funcId = row[1];
    say(`reusing function "${FUNC_NAME}" (${funcId})`);
  } else {
    const tmp = mkdtempSync(join(tmpdir(), "gate-ledger-func-"));
    try {
      execFileSync("telnyx-edge", ["new-func", "--name", FUNC_NAME, "--language", "ts"], {
        cwd: tmp,
        encoding: "utf8",
        timeout: 120_000,
      });
      const scaffold = readFileSync(join(tmp, FUNC_NAME, "func.toml"), "utf8");
      funcId = scaffold.match(/func_id\s*=\s*"([0-9a-f-]{36})"/)?.[1];
      if (!funcId) throw new Error("could not read the function id from the scaffold");
      say(`created function "${FUNC_NAME}" (${funcId})`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  const block = `\n[edge_compute]\nfunc_id = "${funcId}"\nfunc_name = "${FUNC_NAME}"\n`;
  writeFileSync(tomlPath, toml + block);
  say(`stamped [edge_compute] into telnyx.toml`);
}

/** The demo's SQL database for the ledger — env override, reuse by name, or create. */
function ensureSqlDb(): string {
  const envId = process.env.SQLDB_NAMESPACE_ID;
  if (envId) {
    say(`using SQL database ${envId} (SQLDB_NAMESPACE_ID)`);
    return envId;
  }
  const saved = loadDemoFile()?.sqldb_id as string | undefined;
  if (saved) {
    say(`reusing SQL database ${saved} (from .gate-ledger-demo.json)`);
    return saved;
  }
  const list = execFileSync("telnyx-edge", ["storage", "sqldb", "list"], { encoding: "utf8", timeout: 60_000 });
  for (const line of list.split("\n")) {
    const m = line.match(/^([0-9a-f-]{36})\s+(\S+)/);
    if (m && m[2] === SQLDB_NAME) {
      say(`reusing SQL database "${m[2]}" (${m[1]})`);
      return m[1];
    }
  }
  const created = execFileSync("telnyx-edge", ["storage", "sqldb", "create", "--name", SQLDB_NAME], {
    encoding: "utf8",
    timeout: 120_000,
  });
  const id = created.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0];
  if (!id) throw new Error(`could not create the SQL database or read its id from: ${created.slice(0, 200)}`);
  say(`created SQL database "${SQLDB_NAME}" (${id}) — provisioning runs in the background`);
  return id;
}

function stampTelnyxToml(instanceId: string, interfaceId: string, sqldbId: string): boolean {
  const tomlPath = new URL("../telnyx.toml", import.meta.url);
  if (!existsSync(tomlPath)) return false;
  let toml = readFileSync(tomlPath, "utf8");

  const envLine = `AGENT_GATEWAY_INSTANCE_ID = "${instanceId}"`;
  if (/^AGENT_GATEWAY_INSTANCE_ID\s*=/m.test(toml)) {
    toml = toml.replace(/^AGENT_GATEWAY_INSTANCE_ID\s*=.*$/m, envLine);
  } else if (/\[env_vars\]/.test(toml)) {
    toml = toml.replace(/\[env_vars\]/, `[env_vars]\n${envLine}`);
  } else {
    toml += `\n[env_vars]\n${envLine}\n`;
  }

  const netLine = `id = "${interfaceId}"`;
  if (/\[network\.GATEWAY_NET\]/.test(toml)) {
    toml = toml.replace(/\[network\.GATEWAY_NET\]\nid = "[^"]*"/, `[network.GATEWAY_NET]\n${netLine}`);
  } else {
    toml += `\n[network.GATEWAY_NET]\n${netLine}\n`;
  }

  if (/<sqldb-namespace-uuid>/.test(toml)) {
    toml = toml.replace("<sqldb-namespace-uuid>", sqldbId);
    say(`stamped SQL database id into telnyx.toml ([storage.sqldb.LEDGER_DB].id)`);
  }

  writeFileSync(tomlPath, toml);
  return true;
}

/** Find the demo's own network by name — provisioning is idempotent, never touches other networks.
 * Note: telnyx() already unwraps the `data` envelope, so these helpers work with bare arrays. */
async function ensureNetwork(): Promise<Network> {
  const found = await telnyx<Network[]>("GET", `/networks?filter[name]=${encodeURIComponent(NETWORK_NAME)}`);
  const existing = (Array.isArray(found) ? found : [found]).find((n) => n.name === NETWORK_NAME);
  if (existing) {
    say(`reusing dedicated network "${existing.name}" (${existing.id})`);
    return existing;
  }
  const net = await telnyx<Network>("POST", "/networks", { name: NETWORK_NAME });
  say(`created dedicated network "${NETWORK_NAME}" (${net.id})`);
  return net;
}

/** Find (or create) the demo's WireGuard Interface on its network; `name` is required by the API. */
async function ensureInterface(networkId: string): Promise<string> {
  const listed = await telnyx<Array<{ id: string; status: string }>>(
    "GET",
    `/wireguard_interfaces?filter[network_id]=${encodeURIComponent(networkId)}`
  );
  let iface = (Array.isArray(listed) ? listed : [listed])[0];
  if (!iface) {
    say(`creating WireGuard Interface "${NETWORK_NAME}" in ${NETWORK_REGION} ($0/month — the SIP variant carries the MRC) ...`);
    iface = await telnyx<{ id: string; status: string }>("POST", "/wireguard_interfaces", {
      name: NETWORK_NAME,
      network_id: networkId,
      region_code: NETWORK_REGION,
    });
  } else {
    say(`reusing WireGuard Interface ${iface.id} (status ${iface.status})`);
  }
  const deadline = Date.now() + 5 * 60 * 1000;
  let status = iface.status;
  while (status !== "provisioned" && status !== "failed") {
    if (Date.now() > deadline) throw new Error(`interface ${iface.id} still ${status} after 5m`);
    await sleep(5_000);
    status = (await telnyx<{ id: string; status: string }>("GET", `/wireguard_interfaces/${iface.id}`)).status;
    say(`  interface status: ${status}`);
  }
  if (status === "failed") throw new Error(`interface ${iface.id} failed to provision`);
  return iface.id;
}

async function createGateway(ifaceId: string): Promise<Gateway> {
  const found = await telnyx<Gateway[]>("GET", "/agent_gateways");
  const existing = (Array.isArray(found) ? found : [found]).find((g) => g.name === GATEWAY_NAME);
  if (existing) {
    say(`reusing Agent Gateway instance ${existing.id} (status=${existing.status}, created ${existing.created_at})`);
    if (existing.created_at < "2026-10-29") {
      say(`  ⚠ created before 2026-10-29: budgets enforce only on newer instances (AIPLAT-1630) — prefer a fresh one`);
    }
    return waitForReady(existing);
  }
  say(`creating Agent Gateway instance "${GATEWAY_NAME}" on interface ${ifaceId} ...`);
  const gw = await telnyx<Gateway>("POST", "/agent_gateways", { name: GATEWAY_NAME, wireguard_interface_id: ifaceId });
  say(`  instance ${gw.id} status=${gw.status} — waiting for ready (pending -> provisioning -> ready)`);
  return waitForReady(gw);
}

/** Poll a gateway until it is `ready` (or `failed`). */
async function waitForReady(gw: Gateway): Promise<Gateway> {
  const deadline = Date.now() + 10 * 60 * 1000;
  let current = gw.status;
  while (current !== "ready" && current !== "failed") {
    if (Date.now() > deadline) throw new Error(`gateway ${gw.id} still ${current} after 10m`);
    await sleep(10_000);
    current = (await telnyx<Gateway>("GET", `/agent_gateways/${gw.id}`)).status;
    say(`  status: ${current}`);
  }
  if (current === "failed") throw new Error(`gateway ${gw.id} failed to provision`);
  return telnyx<Gateway>("GET", `/agent_gateways/${gw.id}`);
}

/** Issue any of the demo keys that do not exist yet; reuse the ones that do. */
async function ensureKeys(gatewayId: string, budget: number): Promise<{ support: GatewayKey; staging: GatewayKey }> {
  const existing = await telnyx<GatewayKey[]>("GET", `/agent_gateways/${gatewayId}/keys`);
  const find = (name: string) => (Array.isArray(existing) ? existing : [existing]).find((k) => k.name === name);
  let support: GatewayKey | undefined = find("support");
  if (!support) {
    support = await telnyx<GatewayKey>("POST", `/agent_gateways/${gatewayId}/keys`, { name: "support", max_budget: budget, budget_resets_every: "30d" });
    if (support.key === undefined) throw new Error("support key came back without its value — aborting (it is shown on create only)");
    say(`issued support key id=${support.id.slice(0, 12)}…`);
  } else {
    say(`reusing existing support key id=${support.id.slice(0, 12)}… (its value already lives in the worker secrets)`);
  }
  let staging: GatewayKey | undefined = find("staging");
  if (!staging) {
    staging = await telnyx<GatewayKey>("POST", `/agent_gateways/${gatewayId}/keys`, { name: "staging", max_budget: budget, budget_resets_every: "30d" });
  }
  await telnyx("PATCH", `/agent_gateways/${gatewayId}/keys/${staging.id}`, { blocked: true });
  say(`staging key id=${staging.id.slice(0, 12)}… blocked=true`);
  return { support, staging };
}

/** Push one secret to the deployed worker; falls back to a manual command. */
function pushSecret(name: string, value: string): void {
  try {
    execFileSync("telnyx-edge", ["secrets", "add", name, value], { stdio: "pipe", timeout: 60_000 });
    say(`  pushed secret ${name} to the worker (telnyx-edge secrets add)`);
  } catch (err) {
    // The value exists only here (the API shows it on create), so surface it
    // for the manual command — it never lands on disk or in the repo.
    console.warn(`  ⚠ could not push ${name} automatically (${(err as Error).message.split("\n")[0]}).`);
    console.warn(`    run it manually before deploying (value shown once, never written to disk):`);
    console.warn(`      telnyx-edge secrets add ${name} ${value}`);
    throw new Error(`failed to push secret ${name} — see the manual command above`);
  }
}

async function main(): Promise<void> {
  loadDotEnv();
  console.log("Gate Ledger — demo setup (live account, dedicated resources, no mocks)");
  const reused = loadDemoFile();

  // 1. Dedicated network + interface (never touches anything pre-existing)
  const net = await ensureNetwork();
  const interfaceId = await ensureInterface(net.id);
  say(`demo interface ready: ${interfaceId}`);

  // 2. Gateway instance (reused by the saved/env id, by name, or created fresh)
  let gw: Gateway;
  const existingInstanceId = process.env.AGENT_GATEWAY_INSTANCE_ID ?? (reused?.id as string | undefined);
  if (existingInstanceId) {
    gw = await telnyx<Gateway>("GET", `/agent_gateways/${existingInstanceId}`);
    say(`reusing instance ${gw.id} (status=${gw.status}, created ${gw.created_at})`);
    if (gw.created_at < "2026-10-29") {
      say(`  ⚠ created before 2026-10-29: budgets enforce only on newer instances (AIPLAT-1630) — prefer a fresh one`);
    }
    gw = await waitForReady(gw);
  } else {
    gw = await createGateway(interfaceId);
  }

  // 3. Keys (new values are shown once by the API and pushed straight to the
  // worker as secrets; values are never written to disk).
  const budget = Number(process.env.SUPPORT_BUDGET_USD ?? 0.02);
  const { support, staging } = await ensureKeys(gw.id, budget);
  if (support.key !== undefined) pushSecret("SUPPORT_KEY_VALUE", support.key as string);
  if (staging.key !== undefined) pushSecret("STAGING_KEY_VALUE", staging.key as string);

  // 4. Persist ids/budgets only — key values never touch disk.
  const sqldbId = ensureSqlDb();
  const state = {
    id: gw.id,
    name: gw.name,
    network_id: net.id,
    wireguard_interface_id: interfaceId,
    sqldb_id: sqldbId,
    gateway_url: gw.gateway_url,
    support_key_id: support.id,
    staging_key_id: staging.id,
    support_budget_usd: Number(process.env.SUPPORT_BUDGET_USD ?? 0.02),
    warn_pct: Number(process.env.WARN_PCT ?? 80),
    block_ttl: Number(process.env.BLOCK_TTL ?? 60),
    created_at: new Date().toISOString(),
  };
  writeFileSync(new URL("../.gate-ledger-demo.json", import.meta.url), JSON.stringify(state, null, 2) + "\n");
  say(`saved .gate-ledger-demo.json (ids and budgets only — key values live in worker secrets)`);

  ensureFuncId();
  if (stampTelnyxToml(gw.id, interfaceId as string, sqldbId)) {
    say(`stamped AGENT_GATEWAY_INSTANCE_ID + [network.GATEWAY_NET].id into telnyx.toml`);
    say(`next: telnyx-edge types && telnyx-edge ship`);
  }

  const worker = process.env.WORKER_URL;
  if (worker) {
    const res = await fetch(`${worker.replace(/\/$/, "")}/adopt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instanceId: gw.id }),
    });
    const body = await res.text();
    say(`adopted via ${worker}/adopt -> ${res.status} ${body}`);
    say(`done. then: npm run driver   # warn → 422 → one post-grace staging call`);
  } else {
    say(`next steps:`);
    say(`  telnyx-edge types && telnyx-edge ship`);
    say(`  # set WORKER_URL in .env to the printed URL, then re-run npm run setup (adopts) or:`);
    say(`  curl -X POST https://<your-worker-host>/adopt -H 'content-type: application/json' -d '{"instanceId":"${gw.id}"}'`);
    say(`  npm run driver`);
  }
}

main().catch((err: Error) => {
  console.error(`\nsetup failed: ${err.message}`);
  appendFileSync(new URL("../setup.log", import.meta.url), `${new Date().toISOString()} ${err.message}\n`);
  process.exit(1);
});
