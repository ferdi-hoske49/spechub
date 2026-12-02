import { json } from "@/lib/api/handler";
import { JiraClient } from "@/lib/jira/client";

export const dynamic = "force-dynamic";

export const GET = json(async (_req: Request, ctx: RouteContext<"/api/jira/issues/[key]">) => {
  const { key } = await ctx.params;
  const jira = await JiraClient.fromSettings();
  return jira.getIssue(key);
});
