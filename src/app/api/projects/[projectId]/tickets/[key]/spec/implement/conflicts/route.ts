import { json, readJson } from "@/lib/api/handler";
import { checkChangeRepoConflicts } from "@/lib/local/service";

export const dynamic = "force-dynamic";

/** Merge conflict check of the local feature branch against its base branch (in memory, the working tree is not touched). */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/conflicts">) => {
  const { projectId, key } = await ctx.params;
  const { repoKey } = await readJson<{ repoKey?: string }>(req);
  return checkChangeRepoConflicts(projectId, key, String(repoKey ?? ""));
});
