import { json, readJson } from "@/lib/api/handler";
import { startImplementation } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Body: { instruction?: string } – without instruction: implement / continue the open tasks; with: follow-up change request. */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement">) => {
  const { projectId, key } = await ctx.params;
  const { instruction } = await readJson<{ instruction?: string }>(req);
  return { runId: await startImplementation(projectId, key, instruction) };
});
