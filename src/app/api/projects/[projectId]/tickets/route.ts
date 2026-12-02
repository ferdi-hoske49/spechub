import { json } from "@/lib/api/handler";
import { JiraClient } from "@/lib/jira/client";
import { getProject } from "@/lib/projects";

export const dynamic = "force-dynamic";

/**
 * Tickets of the project's board grouped by sprint (active, future, backlog, recently closed).
 * ?mine=1|0 overrides the project's "only my tickets" setting.
 */
export const GET = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets">) => {
  const { projectId } = await ctx.params;
  const project = await getProject(projectId);
  const mine = new URL(req.url).searchParams.get("mine");
  const jira = await JiraClient.fromSettings();
  return jira.getBoardTickets(project.jiraBoardId, { onlyMine: mine === null ? project.onlyMyTickets : mine === "1" || mine === "true" });
});
