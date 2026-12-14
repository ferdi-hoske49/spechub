import { json, readJson } from "@/lib/api/handler";
import { pushChangeRepo } from "@/lib/local/service";

export const dynamic = "force-dynamic";

/** Pushes the local commits of the feature branch (fast-forward only, with the configured token). */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/push">) => {
  const { projectId, key } = await ctx.params;
  const { repoKey } = await readJson<{ repoKey?: string }>(req);
  return pushChangeRepo(projectId, key, String(repoKey ?? ""));
});
