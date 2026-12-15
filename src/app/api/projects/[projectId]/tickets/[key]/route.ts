import { json } from "@/lib/api/handler";
import { getProject } from "@/lib/projects";
import { trackerFor } from "@/lib/tickets/tracker";

export const dynamic = "force-dynamic";

/** One ticket with all details, from the project's ticket source (Jira or GitHub). */
export const GET = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]">) => {
  const { projectId, key } = await ctx.params;
  const tracker = await trackerFor(await getProject(projectId));
  return tracker.getIssue(key);
});
