import { json, readJson } from "@/lib/api/handler";
import { setChangeTask } from "@/lib/local/service";

export const dynamic = "force-dynamic";

/** Ticks a task of tasks.md off (or on again) by hand in the working tree of the checked-out feature branch. */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/tasks">) => {
  const { projectId, key } = await ctx.params;
  return setChangeTask(projectId, key, await readJson(req));
});
