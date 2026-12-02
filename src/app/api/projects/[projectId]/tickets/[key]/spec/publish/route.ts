import { json } from "@/lib/api/handler";
import { publishChange } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Validates the specs and creates the feature branch with a single commit (never overwrites). */
export const POST = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/publish">) => {
  const { projectId, key } = await ctx.params;
  return publishChange(projectId, key);
});
