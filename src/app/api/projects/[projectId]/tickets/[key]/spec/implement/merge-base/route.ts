import { json, readJson } from "@/lib/api/handler";
import { mergeBaseChangeRepo } from "@/lib/local/service";

export const dynamic = "force-dynamic";

/** Merges the current base branch into the local feature branch (merge, no rebase; nothing is pushed). */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/merge-base">) => {
  const { projectId, key } = await ctx.params;
  const { repoKey } = await readJson<{ repoKey?: string }>(req);
  return mergeBaseChangeRepo(projectId, key, String(repoKey ?? ""));
});
