import { json, readJson } from "@/lib/api/handler";
import { startGeneration } from "@/lib/specs/service";
import { isScmKind } from "@/lib/scm/types";

export const dynamic = "force-dynamic";

/**
 * Body: { provider?: "github" | "gitlab", repository?: "<path>", scope?: "auto" | "single" }
 * repository = primary target (default: the project's first repository) · scope "auto" (default for multi-repository projects):
 * the agent writes a change into every repository that needs code changes · "single": only into the primary repository.
 */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/generate">) => {
  const { projectId, key } = await ctx.params;
  const { provider, repository, scope } = await readJson<{ provider?: string; repository?: string; scope?: string }>(req);
  const target = repository?.trim() ? { provider: isScmKind(provider) ? provider : undefined, fullName: repository.trim() } : null;
  return { runId: await startGeneration(projectId, key, target, scope === "auto" || scope === "single" ? scope : undefined) };
});
