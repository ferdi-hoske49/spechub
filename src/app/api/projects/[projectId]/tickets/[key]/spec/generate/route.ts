import { json, readJson } from "@/lib/api/handler";
import { startGeneration } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Body: { repository?: "owner/repo" } – target repository of the project (default: the first one). */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/generate">) => {
  const { projectId, key } = await ctx.params;
  const { repository } = await readJson<{ repository?: string }>(req);
  return { runId: await startGeneration(projectId, key, repository?.trim() || null) };
});
