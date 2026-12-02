import { json, readJson } from "@/lib/api/handler";
import { deleteProject, getProject, updateProject, type ProjectInput } from "@/lib/projects";

export const dynamic = "force-dynamic";

type Ctx = RouteContext<"/api/projects/[projectId]">;

export const GET = json(async (_req: Request, ctx: Ctx) => getProject((await ctx.params).projectId));

export const PUT = json(async (req: Request, ctx: Ctx) => updateProject((await ctx.params).projectId, await readJson<ProjectInput>(req)));

/** Deletes the project and its local spec drafts. Remote branches are never touched. */
export const DELETE = json(async (_req: Request, ctx: Ctx) => {
  await deleteProject((await ctx.params).projectId);
  return { ok: true };
});
