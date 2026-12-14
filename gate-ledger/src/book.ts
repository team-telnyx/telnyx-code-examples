// DeskBook — the one-screen book returned by GateLedger.ledger() over the
// Agent SDK stub. Shared by src/index.ts (the actor) and src/desk-page.ts
// (the read-only desk UI) so both sides can never drift apart.

export interface DeskKey {
  keyId: string;
  name: string;
  maxBudget: number | null;
  budgetResetsAt: string | null;
  blocked: boolean;
  spendUsd: number;
  pctOfBudget: number | null;
  flags: { warn: boolean; budgetExceeded: boolean; dormant: boolean };
  violation: string | null;
}

export interface DeskBook {
  instanceId: string;
  adoptedAt: string | null;
  sweepCount: number;
  cursors: { spendLogs: string | null };
  keys: DeskKey[];
  totals: { spendUsd: number; keys: number; flagged: number; violations: number };
}
