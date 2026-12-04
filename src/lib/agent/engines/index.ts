import "server-only";
import { getAgentEngineId } from "@/lib/settings";
import { claudeAgentSdkEngine } from "./claude-agent-sdk";
import { piEngine } from "./pi";
import type { AgentEngine, AgentEngineId } from "./types";

export * from "./types";

/** Registered agent engines. Add a new runtime by implementing AgentEngine and listing it here. */
export const AGENT_ENGINES: Record<AgentEngineId, AgentEngine> = {
  pi: piEngine,
  "claude-agent-sdk": claudeAgentSdkEngine,
};

export async function getAgentEngine(): Promise<AgentEngine> {
  return AGENT_ENGINES[await getAgentEngineId()];
}
