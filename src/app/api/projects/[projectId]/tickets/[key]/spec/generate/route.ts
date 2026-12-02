import { json, readJson } from "@/lib/api/handler";
import { startGeneration } from "@/lib/specs/service";
import { isScmKind } from "@/lib/scm/types";

export const dynamic = "force-dynamic";

/** Body: { provider?: "github" | "gitlab", repository?: "<path>" } – target repository of the project (default: the first one). */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/generate">) => {
  const { projectId, key } = await ctx.params;
  const { provider, repository } = await readJson<{ provider?: string; repository?: string }>(req);
  const target = repository?.trim() ? { provider: isScmKind(provider) ? provider : undefined, fullName: repository.trim() } : null;
  return { runId: await startGeneration(projectId, key, target) };
});
