import { json } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { cancelRun, findChange } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

export const POST = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/cancel">) => {
  const { projectId, key } = await ctx.params;
  const change = await findChange(projectId, key);
  if (!change) throw new AppError("No specs for this ticket.", 404);
  return { cancelled: cancelRun(change.id) };
});
