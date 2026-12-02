import { json } from "@/lib/api/handler";
import { startGeneration } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

export const POST = json(async (_req: Request, ctx: RouteContext<"/api/tickets/[key]/spec/generate">) => {
  const { key } = await ctx.params;
  return { runId: await startGeneration(key) };
});
