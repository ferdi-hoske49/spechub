import { json, readJson } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { importExisting } from "@/lib/specs/service";
import { isScmKind } from "@/lib/scm/types";

export const dynamic = "force-dynamic";

export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/import">) => {
  const { projectId, key } = await ctx.params;
  const b = await readJson<{ provider?: string; repository?: string; ref?: string; path?: string }>(req);
  if (!b.ref || !b.path) throw new AppError("ref and path are required.");
  return { id: await importExisting(projectId, key, { provider: isScmKind(b.provider) ? b.provider : null, repository: b.repository ?? null, ref: b.ref, path: b.path }) };
});
