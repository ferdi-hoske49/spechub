import { json, readJson } from "@/lib/api/handler";
import { startRefinement } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/refine">) => {
  const { projectId, key } = await ctx.params;
  const { instruction } = await readJson<{ instruction?: string }>(req);
  return { runId: await startRefinement(projectId, key, instruction ?? "") };
});
