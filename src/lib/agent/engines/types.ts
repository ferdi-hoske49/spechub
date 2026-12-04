import type { RunEvent } from "../events";
import type { ToolDef } from "../tools/types";

export const AGENT_ENGINE_IDS = ["pi", "claude-agent-sdk"] as const;
export type AgentEngineId = (typeof AGENT_ENGINE_IDS)[number];

export function isAgentEngineId(v: unknown): v is AgentEngineId {
  return typeof v === "string" && (AGENT_ENGINE_IDS as readonly string[]).includes(v);
}

export interface AgentSessionOptions {
  runId: string;
  systemPrompt: string;
  tools: ToolDef[];
  /** Safety limit for model round trips (engines enforce it in their own way). */
  maxTurns: number;
  /** Working directory for engines that need one (built-in file tools stay disabled). */
  cwd?: string;
  /** Streams text / thinking / tool / status events to the UI. */
  emit: (event: RunEvent) => void;
}

/** One conversation with the agent. Subsequent prompt() calls continue the same conversation. */
export interface AgentSession {
  /** "provider/model" label for logs and the run record. */
  readonly model: string;
  /** Sends a user message and resolves when the agent has finished its turn. Throws on LLM errors, aborts and the turn limit. */
  prompt(text: string): Promise<void>;
  /** Final assistant text of the most recent prompt. */
  lastText(): string;
  /** Estimated cumulative cost in USD (engines that report it). */
  costUsd?(): number | null;
  abort(): void;
  close(): Promise<void>;
}

export interface AgentModelInfo {
  id: string;
  name: string;
  reasoning: boolean;
  contextWindow?: number;
}

export interface AgentTestResult {
  model: string;
  reply: string;
  /** Extra info, e.g. which credential the engine authenticated with. */
  detail?: string;
}

/** Pluggable agent runtime (harness + model access). Each engine reads its own configuration from Settings. */
export interface AgentEngine {
  readonly id: AgentEngineId;
  readonly label: string;
  createSession(options: AgentSessionOptions): Promise<AgentSession>;
  /** Sends a tiny prompt with the saved configuration. */
  test(): Promise<AgentTestResult>;
}

export class AgentBudgetError extends Error {
  constructor(maxBudgetUsd: number | undefined) {
    super(`Agent exceeded the cost limit${maxBudgetUsd ? ` of $${maxBudgetUsd}` : ""}.`);
    this.name = "AgentBudgetError";
  }
}

export class AgentTurnLimitError extends Error {
  constructor(maxTurns: number) {
    super(`Agent exceeded the maximum of ${maxTurns} turns.`);
    this.name = "AgentTurnLimitError";
  }
}
