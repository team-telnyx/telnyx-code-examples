// Shared helpers for the gate-ledger demo scripts (setup / driver / desk).
// Loaded with `npx tsx` — credentials come from .env, never from code.

import { readFileSync } from "node:fs";

export function loadDotEnv(file = ".env"): void {
  try {
    const raw = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && m[2] !== "" && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    // No .env — values must come from the environment.
  }
}

export const BASE = () => process.env.TELNYX_API_BASE || "https://api.telnyx.com/v2";

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`Telnyx ${status}: ${body.slice(0, 300)}`);
  }
}

/** One call against api.telnyx.com/v2. Returns the unwrapped `data` payload. */
export async function telnyx<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey) throw new Error("TELNYX_API_KEY is not set — copy .env.example to .env and fill it in");
  const res = await fetch(`${BASE()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new ApiError(res.status, text);
  const parsed = text ? JSON.parse(text) : {};
  return (parsed.data ?? parsed) as T;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const usd = (n: number | null): string => (n === null ? "—" : `$${n.toFixed(4)}`);

export const ts = (): string => new Date().toISOString().slice(11, 19);

/** Terminal section header. */
export function say(...parts: string[]): void {
  console.log(`\n[${ts()}] ${parts.join(" ")}`);
}
