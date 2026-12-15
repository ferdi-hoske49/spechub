import { json } from "@/lib/api/handler";
import { getProject } from "@/lib/projects";
import { db } from "@/lib/db";
import type { BoardTickets } from "@/lib/jira/types";
import { trackerFor } from "@/lib/tickets/tracker";

export const dynamic = "force-dynamic";

/**
 * Tickets of the project's board – a Jira board grouped by sprint (active, future, backlog, recently closed) or a GitHub Project
 * grouped by iteration. ?mine=1|0 overrides the project's "only my tickets" setting. `manualStages`: tickets moved by hand on the
 * board (no-code tickets).
 */
export const GET = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets">) => {
  const { projectId } = await ctx.params;
  const project = await getProject(projectId);
  const mine = new URL(req.url).searchParams.get("mine");
  const tracker = await trackerFor(project);
  const [board, overrides] = await Promise.all([
    tracker.getBoardTickets({ onlyMine: mine === null ? project.onlyMyTickets : mine === "1" || mine === "true" }),
    db.ticketOverride.findMany({ where: { projectId }, select: { issueKey: true, stage: true } }),
  ]);
  return { ...board, manualStages: Object.fromEntries(overrides.map((o) => [o.issueKey, o.stage])) } satisfies BoardTickets;
});
