import { json } from "@/lib/api/handler";
import { undoLastRun } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

export const POST = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/undo">) => {
  const { projectId, key } = await ctx.params;
  return undoLastRun(projectId, key);
});
