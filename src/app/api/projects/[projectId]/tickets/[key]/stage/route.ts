import { json, readJson } from "@/lib/api/handler";
import { moveTicket, resetTicket } from "@/lib/overview/manual";
import { buildTicketStage } from "@/lib/overview/service";

export const dynamic = "force-dynamic";

/** Current stage of the ticket on the overview board. */
export const GET = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/stage">) => {
  const { projectId, key } = await ctx.params;
  return buildTicketStage(projectId, key);
});

/** Moves a ticket to another stage of the overview board by hand (and Jira with it). */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/stage">) => {
  const { projectId, key } = await ctx.params;
  return moveTicket(projectId, key, await readJson(req));
});

/** Back to the automatic stage. */
export const DELETE = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/stage">) => {
  const { projectId, key } = await ctx.params;
  return resetTicket(projectId, key);
});
