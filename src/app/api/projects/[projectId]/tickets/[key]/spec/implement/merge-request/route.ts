import { json } from "@/lib/api/handler";
import { createMergeRequests } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Opens a draft pull / merge request per repository (returns existing ones). */
export const POST = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/merge-request">) => {
  const { projectId, key } = await ctx.params;
  return createMergeRequests(projectId, key);
});
