import { Agent } from "@telnyx/edge-runtime";
import worker, { GateLedger } from "./src/index";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error("SMOKE FAIL: " + msg);
}

async function run(): Promise<void> {
  assert(typeof GateLedger === "function", "GateLedger is exported as a class");
  assert(GateLedger.prototype instanceof Agent, "GateLedger extends Agent");

  const methods = ["onAdopt", "onSweep", "onBudgetCheck", "onBlockedHit", "onHousekeep", "ledger"];
  for (const m of methods) {
    assert(typeof (GateLedger.prototype as Record<string, unknown>)[m] === "function", `GateLedger.${m} is a method`);
  }

  assert(typeof worker.fetch === "function", "default export exposes fetch()");

  // POST /drive validation — an unknown key must 400 before any env binding is touched.
  const driveRes = await worker.fetch(
    new Request("https://worker.internal/drive", { method: "POST", body: JSON.stringify({ key: "nope" }) }),
    {} as never
  );
  assert(driveRes.status === 400, "POST /drive rejects unknown keys with 400 before touching bindings");
  assert((await driveRes.json() as { error?: string }).error?.includes("support"), "POST /drive names the valid keys in its error");

  const probe = Object.create(GateLedger.prototype) as { initialState(): Record<string, unknown> };
  const st = probe.initialState();
  assert(st.instanceId === "", "initialState.instanceId is empty");
  assert((st.cursors as { spendLogs: unknown }).spendLogs === null, "initialState.cursors.spendLogs is null");
  assert(typeof st.flaggedKeys === "object", "initialState.flaggedKeys is an object");
  assert(typeof st.blockedViolations === "object", "initialState.blockedViolations is an object");

  console.log("smoke_test: OK \u2014 GateLedger actor, RPC surface, and worker fetch are wired.");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
