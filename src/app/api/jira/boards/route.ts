import { json, readJson } from "@/lib/api/handler";
import { JiraClient } from "@/lib/jira/client";
import type { JiraAuthType } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const POST = json(async (req: Request) => {
  const b = await readJson<{ q?: string; jiraBaseUrl?: string; jiraAuthType?: JiraAuthType; jiraEmail?: string; jiraToken?: string }>(req);
  const jira = await JiraClient.fromSettings({
    baseUrl: b.jiraBaseUrl?.trim() || undefined,
    authType: b.jiraAuthType,
    email: b.jiraEmail?.trim() || undefined,
    token: b.jiraToken?.trim() || undefined,
  });
  return { boards: await jira.listBoards(b.q?.trim() || undefined) };
});
