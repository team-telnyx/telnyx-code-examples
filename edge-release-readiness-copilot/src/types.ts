// Shared types: the function's bindings environment and small helpers.
import type { ManagedAgentSpec, ManagedEnv } from "@telnyx/acp/managed";
import type { ActorNamespace, ActorStub, IdFromNameOptions, SqlDatabase } from "@telnyx/edge-runtime";
import type { ReleaseCopilot } from "./agent.ts";

/** The platform client the `[telnyx]` binding provides (post/get/delete over /v2). */
export interface TelnyxClient {
  post<T = any>(path: string, opts?: { body?: unknown; query?: Record<string, unknown> }): Promise<T>;
  get<T = any>(path: string, opts?: { query?: Record<string, unknown> }): Promise<T>;
  delete<T = any>(path: string, opts?: Record<string, never>): Promise<T>;
}

/** The actor class this function ships. */
export type CopilotClass = new (ctx: unknown, env: ManagedEnv) => ReleaseCopilot;

export type CopilotStub = ActorStub & Pick<ReleaseCopilot, "beginRun" | "receive">;

export interface CopilotNamespace extends ActorNamespace {
  idFromName(name: string, options?: IdFromNameOptions): CopilotStub;
}

/** The function's bindings, as declared in telnyx.toml. */
export interface AppEnv extends ManagedEnv {
  COPILOT: CopilotNamespace;
  DB: SqlDatabase;
}

/** A row of the releases table. */
export interface ReleaseRow {
  id: string;
  repo: string;
  tag: string;
  release_url: string | null;
  published_at: string | null;
  status: string;
  error: string | null;
  summary: string | null;
  email_subject: string | null;
  created_at: string;
  updated_at: string;
}

/** A row of the findings table. */
export interface FindingRow {
  id: string;
  release_id: string;
  kind: "change" | "impact" | "question";
  area: string | null;
  title: string;
  detail: string | null;
  severity: string | null;
  confidence: string | null;
  source_url: string;
  source_title: string | null;
  retrieved_at: string;
  sort: number;
}

/** A row of the feedback table. */
export interface FeedbackRow {
  id: string;
  release_id: string;
  finding_id: string | null;
  vote: string;
  comment: string | null;
  source: string | null;
  created_at: string;
}

/** A row of the emails table. */
export interface EmailRow {
  release_id: string;
  to_email: string;
  subject: string;
  body_md: string;
  status: string;
  sent_at: string | null;
  message_id: string | null;
}

/** The findings JSON the research agent replies with (parsed and validated in agent.ts). */
export interface ResearchReport {
  repo: string;
  tag: string;
  release_url?: string;
  published_at?: string;
  summary: string;
  email_subject?: string;
  changes: ResearchChange[];
  impacts: ResearchImpact[];
  questions: ResearchQuestion[];
}

export interface ResearchChange {
  area?: string;
  title: string;
  detail?: string;
  confidence?: string;
  source_url: string;
  source_title?: string;
}

export interface ResearchImpact {
  area?: string;
  title: string;
  detail?: string;
  severity?: string;
  source_url: string;
  source_title?: string;
}

export interface ResearchQuestion {
  question: string;
  why_it_matters?: string;
  source_url: string;
  source_title?: string;
}

/** Research and summarisation models (Telnyx-hosted; no extra API key needed). */
export const MODELS = {
  /** The research agent: fast, good structured output, proven with @telnyx/acp. */
  research: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
  /** Summarising a source page for the voice assistant (must answer in seconds). */
  summarizer: "Qwen/Qwen3.8-27B",
  /** The voice assistant itself. */
  voice: "zai-org/GLM-5.3-Flash",
} as const;

export type { ManagedAgentSpec };
