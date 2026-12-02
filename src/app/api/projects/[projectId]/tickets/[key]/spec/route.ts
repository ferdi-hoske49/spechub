import { json } from "@/lib/api/handler";
import { discardChange, getChangeView } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

type Ctx = RouteContext<"/api/projects/[projectId]/tickets/[key]/spec">;

export const GET = json(async (_req: Request, ctx: Ctx) => {
  const { projectId, key } = await ctx.params;
  return { change: await getChangeView(projectId, key) };
});

/** Discards the local spec draft (never touches GitHub / GitLab). */
export const DELETE = json(async (_req: Request, ctx: Ctx) => {
  const { projectId, key } = await ctx.params;
  await discardChange(projectId, key);
  return { ok: true };
});
