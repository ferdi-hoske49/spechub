import { json } from "@/lib/api/handler";
import { JiraClient } from "@/lib/jira/client";

export const dynamic = "force-dynamic";

/** Tickets of the configured board grouped by sprint (active, future, backlog, recently closed). */
export const GET = json(async () => {
  const jira = await JiraClient.fromSettings();
  return jira.getBoardTickets();
});
