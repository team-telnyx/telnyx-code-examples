#!/usr/bin/env node
// npm run deploy
//
// Builds and ships the function with telnyx-edge:
//   1. checks .env
//   2. registers the function on the first deploy (telnyx-edge new-func) and
//      writes the func_id into telnyx.toml
//   3. creates the SQL database (once, by name) and applies schema.sql, and
//      binds its id in telnyx.toml
//   4. stores the settings as Telnyx secrets (values in the request body, never
//      on a command line), and creates or updates the voice assistant
//      (scripts/assistant.mjs)
//   5. creates the Agent Memory namespace
//   6. ships the function (telnyx-edge ship)
//   7. records the public URL (and ships again on the first deploy, since the
//      email draft links to it)

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiKey, loadEnv, readState, root, run, say, setEnvValue, telnyx, writeState } from "./lib.mjs";
import { ensureTalkAssistant } from "./assistant.mjs";

const env = loadEnv();
const name = env.FUNCTION_NAME || "edge-release-readiness-copilot";
const manifestPath = join(root, "telnyx.toml");
const DB_NAME = "release-readiness-db";
const MEMORY_NAMESPACE = "release-readiness";
const PREFIX = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_") + "_";

const readManifest = () => readFileSync(manifestPath, "utf8");
const manifestValue = (toml, key) => toml.match(new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, "m"))?.[1];

// 1. settings
const missing = ["TELNYX_API_KEY", "RELEASE_EMAIL_FROM", "RELEASE_EMAIL_TO"].filter((k) => !env[k]);
if (missing.length) {
  console.error(`Missing in .env: ${missing.join(", ")}. Copy .env.example to .env and fill it in (see GUIDE.md).`);
  process.exit(1);
}
apiKey(env); // fails early when no key is available anywhere

// 2. the function (func_id lives in telnyx.toml; kept across deploys)
let funcId = manifestValue(readManifest(), "func_id");
if (!funcId || funcId.startsWith("<")) {
  say(`Registering the function "${name}"`);
  const scratch = mkdtempSync(join(tmpdir(), "rr-copilot-new-func-"));
  try {
    mkdirSync(join(scratch, "empty"));
    run("telnyx-edge", ["new-func", "--name", name, "--from-dir", join(scratch, "empty")], { cwd: scratch, quiet: true });
    const generated = readFileSync(join(scratch, name, "func.toml"), "utf8");
    funcId = generated.match(/func_id\s*=\s*"([^"]+)"/)?.[1];
    if (!funcId) throw new Error("telnyx-edge new-func didn't report the function's id");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const next = readManifest().replace(/\[edge_compute\]\s*\n[^\[]*$/, `[edge_compute]\nfunc_id = "${funcId}"\nfunc_name = "${name}"\n`);
  writeFileSync(manifestPath, next);
  say(`  ✓ func_id ${funcId} written to telnyx.toml`);
}

// 3. the SQL database (created once, by name; the id is bound in the manifest)
say("SQL database");
let dbId = manifestValue(readManifest(), "id");
if (!dbId || dbId.startsWith("<")) {
  const list = await telnyx(env, "GET", "/storage/sqldbs");
  const existing = (list.data ?? []).find((d) => d.name === DB_NAME);
  if (existing) {
    dbId = existing.id;
  } else {
    const created = await telnyx(env, "POST", "/storage/sqldbs", { name: DB_NAME });
    dbId = created.data?.id;
    if (!dbId) throw new Error("couldn't create the SQL database");
    for (let i = 0; i < 30; i++) {
      const g = await telnyx(env, "GET", `/storage/sqldbs/${dbId}`);
      if (g.data?.status === "provision_ok") break;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  writeFileSync(manifestPath, readManifest().replace(/^id = ".*"$/m, `id = "${dbId}"`));
  say(`  ✓ database ${DB_NAME} (${dbId}) bound in telnyx.toml`);
} else {
  say(`  ✓ database ${DB_NAME} already bound (${dbId})`);
}
say("  applying schema.sql");
run("telnyx-edge", ["storage", "sqldb", "execute", dbId, "--remote", "--file", join(root, "schema.sql")]);
say("  ✓ schema applied");

// 4. secrets
say("Storing settings as Telnyx secrets");
const existing = new Set((await telnyx(env, "GET", "/compute/secrets?page[size]=250")).data?.map((s) => s.secret_name) ?? []);
async function setSecret(binding, value) {
  if (!value) return;
  await telnyx(env, "POST", "/compute/secrets", { secret_name: PREFIX + binding, secret_value: value });
  console.log(`  ✓ ${PREFIX}${binding}`);
}
// The link-signing key for the voice tools: generated once, then kept in .env.
if (!env.TALK_SIGNING_KEY) {
  setEnvValue("TALK_SIGNING_KEY", randomBytes(24).toString("base64url"));
  env.TALK_SIGNING_KEY = loadEnv().TALK_SIGNING_KEY;
  console.log("  ✓ TALK_SIGNING_KEY written to .env (new)");
}
await setSecret("EMAIL_FROM", env.RELEASE_EMAIL_FROM);
await setSecret("EMAIL_TO", env.RELEASE_EMAIL_TO);
if (env.TALK_VOICE) await setSecret("TALK_VOICE", env.TALK_VOICE);
await setSecret("TALK_SIGNING_KEY", env.TALK_SIGNING_KEY);

// The voice assistant behind the run page's voice dock.
say("Voice assistant");
const a = await ensureTalkAssistant(env);
console.log(`  ✓ ${a.created ? "created" : "updated"} (${a.id})`);
await setSecret("TALK_ASSISTANT_ID", a.id);

// 5. Agent Memory namespace
say("Agent Memory namespace");
try {
  await telnyx(env, "GET", `/ai/memory/namespaces/${MEMORY_NAMESPACE}`);
  console.log(`  ✓ ${MEMORY_NAMESPACE} already exists`);
} catch {
  await telnyx(env, "POST", "/ai/memory/namespaces", { name: MEMORY_NAMESPACE });
  console.log(`  ✓ created memory namespace ${MEMORY_NAMESPACE}`);
}

// 6. ship
say(`Shipping ${name} (${funcId})`);
run("telnyx-edge", ["ship", "--yes", "--timeout", "25m"]);

// 7. public URL: PUBLIC_URL from .env wins; otherwise the address Telnyx gives the function
const inspected = run("telnyx-edge", ["inspect", name], { quiet: true });
const invokeUrl = inspected.match(/Invoke URL\s+(\S+)/)?.[1];
if (!invokeUrl) throw new Error("couldn't read the function's Invoke URL from telnyx-edge inspect");
const url = (env.PUBLIC_URL || invokeUrl).replace(/\/+$/, "");
const state = readState();
const firstDeploy = !state.publicUrl;
state.functionId = funcId;
state.functionName = name;
state.publicUrl = url;
state.invokeUrl = invokeUrl;
writeState(state);
if (url !== invokeUrl || !existing.has(PREFIX + "PUBLIC_URL")) {
  await setSecret("PUBLIC_URL", url);
  if (firstDeploy) {
    say("Shipping again so the email draft links to the public URL");
    run("telnyx-edge", ["ship", "--yes", "--timeout", "25m"]);
  }
}

const health = await fetch(`${invokeUrl}/health`).then((r) => r.json()).catch((e) => ({ error: String(e) }));
console.log(`\n  ${invokeUrl}/health → ${JSON.stringify(health)}`);
console.log(`\nDeployed. Open ${invokeUrl} to start a run (try vitejs/vite v8.4.0).`);
