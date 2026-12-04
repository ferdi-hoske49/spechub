import { json, readJson } from "@/lib/api/handler";
import { resetImplementation } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Body: { repoKey?: string } – deletes the local workspace(s); remote branches stay untouched. */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/reset">) => {
  const { projectId, key } = await ctx.params;
  const { repoKey } = await readJson<{ repoKey?: string }>(req);
  return resetImplementation(projectId, key, repoKey ?? null);
});
