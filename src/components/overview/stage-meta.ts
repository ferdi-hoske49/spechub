"use client";

import { FileText, GitMerge, GitPullRequest, GitPullRequestDraft, Hammer, Inbox, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/client/api";
import type { Stage } from "@/lib/overview/types";

export const COLUMN: Record<Stage, { label: string; description: string; icon: LucideIcon; accent: string }> = {
  ticket: { label: "Ticket", description: "Incoming – no specs yet", icon: Inbox, accent: "text-slate-600 dark:text-slate-300" },
  specs: { label: "Specs", description: "Generate, refine, publish", icon: FileText, accent: "text-blue-600 dark:text-blue-400" },
  implement: { label: "Implement", description: "Hand it to Claude Code", icon: Hammer, accent: "text-violet-600 dark:text-violet-400" },
  review: { label: "Review", description: "Your changes before the PR · PRs waiting for you", icon: GitPullRequestDraft, accent: "text-amber-600 dark:text-amber-400" },
  pr: { label: "Pull request", description: "Waiting for colleagues", icon: GitPullRequest, accent: "text-emerald-600 dark:text-emerald-400" },
  done: { label: "Merged", description: "Done", icon: GitMerge, accent: "text-muted-foreground" },
};

/** Moves a ticket to another stage of the board by hand (Jira / the GitHub Project status follows) or back to automatic; reports the outcome as a toast. */
export async function moveTicketStage(t: { projectId: string; issueKey: string; stage: Stage | "auto"; baseStage: Stage }): Promise<boolean> {
  const base = `/api/projects/${encodeURIComponent(t.projectId)}/tickets/${encodeURIComponent(t.issueKey)}/stage`;
  try {
    if (t.stage === "auto") {
      await api(base, { method: "DELETE" });
      toast.success(`${t.issueKey}: back to automatic`);
    } else {
      const r = await api<{ jira: { ok: boolean; error?: string; skipped?: string } }>(base, { method: "POST", json: { stage: t.stage, baseStage: t.baseStage } });
      if (!r.jira.ok) toast.warning(`${t.issueKey} moved on the board, but the ticket status was not updated: ${r.jira.error}`, { duration: 12_000 });
      else toast.success(`${t.issueKey} → ${COLUMN[t.stage].label}${r.jira.skipped ? ` (${r.jira.skipped})` : ""}`);
    }
    return true;
  } catch (err) {
    toast.error((err as Error).message);
    return false;
  }
}
