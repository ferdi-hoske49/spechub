import { json } from "@/lib/api/handler";
import { getImplementLocalView } from "@/lib/local/service";

export const dynamic = "force-dynamic";

/** Local checkout state, commits, changed files and task progress of the change's feature branch(es). */
export const GET = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/local">) => {
  const { projectId, key } = await ctx.params;
  return getImplementLocalView(projectId, key);
});
