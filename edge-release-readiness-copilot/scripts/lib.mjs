// Helpers shared by the deploy scripts. No dependencies beyond Node.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const root = new URL("..", import.meta.url).pathname;
const stateFile = join(root, ".edge", "function.json");
const API = "https://api.telnyx.com/v2";

/** KEY=value lines from .env (comments and blanks ignored; quotes stripped). Real environment variables win. */
export function loadEnv(file = join(root, ".env")) {
  const out = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  }
  for (const k of Object.keys(out)) if (process.env[k]) out[k] = process.env[k];
  for (const k of ["TELNYX_API_KEY", "PUBLIC_URL"]) if (process.env[k]) out[k] = process.env[k];
  return out;
}

/** Set (or add) KEY=value in .env, keeping everything else as it is. */
export function setEnvValue(key, value, file = join(root, ".env")) {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const line = `${key}=${value}`;
  const next = new RegExp(`^${key}=.*$`, "m").test(text)
    ? text.replace(new RegExp(`^${key}=.*$`, "m"), line)
    : `${text.replace(/\n*$/, "\n")}${line}\n`;
  writeFileSync(file, next, { mode: 0o600 });
}

/** The Telnyx API key: TELNYX_API_KEY in .env, else the one `telnyx-edge auth` stored. */
export function apiKey(env) {
  if (env.TELNYX_API_KEY) return env.TELNYX_API_KEY;
  const cfg = join(homedir(), ".telnyx-edge", "config.toml");
  const m = existsSync(cfg) ? readFileSync(cfg, "utf8").match(/^api_key\s*=\s*"([^"]+)"/m) : null;
  if (m) return m[1];
  throw new Error("No Telnyx API key: set TELNYX_API_KEY in .env (or run `telnyx-edge auth api-key set`).");
}

/** A Telnyx API call; throws with the API's message on failure. */
export async function telnyx(env, method, path, body) {
  let r;
  for (let attempt = 0; ; attempt++) {
    r = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${apiKey(env)}`, "Content-Type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (r.status !== 429 || attempt >= 4) break;
    const wait = Number(r.headers.get("retry-after")) * 1000 || 5000 * 2 ** attempt;
    console.log(`  (rate limited; retrying in ${Math.round(wait / 1000)} s)`);
    await new Promise((res) => setTimeout(res, wait));
  }
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** The deployed function: { functionId, functionName, publicUrl }, kept in .edge/function.json (git-ignored). */
export function readState() {
  try {
    return JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    return {};
  }
}

export function writeState(state) {
  mkdirSync(join(root, ".edge"), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
}

/** Run a command in the project, streaming its output; throws on failure. */
export function run(cmd, args, { cwd = root, quiet = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, stdio: ["inherit", quiet ? "pipe" : "inherit", "inherit"], encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (exit ${r.status})`);
  return r.stdout ?? "";
}

function redactSensitiveText(value) {
  const text = String(value ?? "");
  return text
    .replace(/\b(TELNYX_API_KEY|API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*([^\s,;]+)/gi, "$1=[REDACTED]")
    .replace(/\b(Bearer)\s+[A-Za-z0-9._\-+/=]+\b/gi, "$1 [REDACTED]")
    .replace(/\b(sk_(live|test)_[A-Za-z0-9]+)\b/gi, "[REDACTED]");
}

export const say = (msg) => console.log(`\n▸ ${redactSensitiveText(msg)}`);
