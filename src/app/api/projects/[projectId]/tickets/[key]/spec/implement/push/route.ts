import { json } from "@/lib/api/handler";
import { pushImplementation } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Pushes the unpushed local commits of all implementation workspaces (fast-forward only). */
export const POST = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/push">) => {
  const { projectId, key } = await ctx.params;
  return pushImplementation(projectId, key);
});
