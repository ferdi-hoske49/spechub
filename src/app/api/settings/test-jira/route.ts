import { json, readJson } from "@/lib/api/handler";
import { JiraClient } from "@/lib/jira/client";
import type { JiraAuthType } from "@/lib/settings";

export const dynamic = "force-dynamic";

interface Body {
  jiraBaseUrl?: string;
  jiraAuthType?: JiraAuthType;
  jiraEmail?: string;
  jiraToken?: string;
}

/** Tests the Jira connection with the given (unsaved) values; blank token = stored token. */
export const POST = json(async (req: Request) => {
  const b = await readJson<Body>(req);
  const jira = await JiraClient.fromSettings({
    baseUrl: b.jiraBaseUrl?.trim() || undefined,
    authType: b.jiraAuthType,
    email: b.jiraEmail?.trim() || undefined,
    token: b.jiraToken?.trim() || undefined,
  });
  const me = await jira.myself();
  return { ok: true, user: me.displayName, email: me.email };
});
