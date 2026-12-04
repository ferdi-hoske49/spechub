import type { NextRequest } from "next/server";
import { json } from "@/lib/api/handler";
import { AGENT_ENGINES, isAgentEngineId } from "@/lib/agent/engines";
import { CLAUDE_AGENT_MODELS } from "@/lib/agent/engines/claude-agent-sdk";
import { listModels, listProviders } from "@/lib/agent/engines/pi/model";

export const dynamic = "force-dynamic";

export const GET = json(async (req: NextRequest) => {
  const engines = Object.values(AGENT_ENGINES).map((e) => ({ id: e.id, label: e.label }));
  const engine = req.nextUrl.searchParams.get("engine");
  if (isAgentEngineId(engine) && engine === "claude-agent-sdk") return { engines, providers: [], models: CLAUDE_AGENT_MODELS };
  const provider = req.nextUrl.searchParams.get("provider");
  return { engines, providers: listProviders(), models: provider ? listModels(provider) : [] };
});
