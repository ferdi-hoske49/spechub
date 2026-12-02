import { json } from "@/lib/api/handler";
import { listChangeSummaries } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

export const GET = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/changes">) => {
  const { projectId } = await ctx.params;
  return { changes: await listChangeSummaries(projectId) };
});
