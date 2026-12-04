import { json } from "@/lib/api/handler";
import { getAgentEngine } from "@/lib/agent/engines";

export const dynamic = "force-dynamic";

/** Sends a tiny prompt with the saved configuration of the selected agent engine. */
export const POST = json(async () => {
  const engine = await getAgentEngine();
  const started = Date.now();
  const r = await engine.test();
  return { ok: true, engine: engine.id, model: r.model, reply: r.reply.slice(0, 200), detail: r.detail ?? null, ms: Date.now() - started };
});
