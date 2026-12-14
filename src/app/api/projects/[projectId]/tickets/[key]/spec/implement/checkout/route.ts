import { json, readJson } from "@/lib/api/handler";
import { checkoutChangeRepo } from "@/lib/local/service";

export const dynamic = "force-dynamic";

/** Checks the feature branch out in the local clone of the repository. */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/checkout">) => {
  const { projectId, key } = await ctx.params;
  const { repoKey } = await readJson<{ repoKey?: string }>(req);
  return checkoutChangeRepo(projectId, key, String(repoKey ?? ""));
});
