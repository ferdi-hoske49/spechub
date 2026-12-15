import "server-only";
import { db } from "@/lib/db";
import { ConfigError, errorMessage } from "@/lib/errors";
import { currentWorkspace } from "@/lib/workspace-context";
import { getJiraSyncConfig, type JiraSyncConfig } from "@/lib/settings";
import type { Stage } from "@/lib/overview/types";
import { trackerForProject, type TicketTracker } from "@/lib/tickets/tracker";

/**
 * The ticket's tracker (Jira, or the Status field of a GitHub Project) follows the pipeline: specs published / implementing → In Progress · implemented or PR open → Review · merged → Done.
 * Each change remembers the last target it pushed (SpecChange.jiraSynced), so a ticket the user moves by hand in Jira is left
 * alone until the pipeline moves on to the next stage.
 */
export type JiraTarget = "todo" | "inprogress" | "review" | "done";

const RANK = { todo: 0, inprogress: 1, review: 2, done: 3 } as const;
const TARGET_RANK: Record<JiraTarget, number> = { todo: RANK.todo, inprogress: RANK.inprogress, review: RANK.review, done: RANK.done };
const TARGET_LABEL: Record<JiraTarget, string> = { todo: "To Do", inprogress: "In Progress", review: "Review", done: "Done" };
const namesFor = (cfg: JiraSyncConfig, target: JiraTarget): string[] => (target === "inprogress" ? cfg.inProgress : cfg[target]);
const RETRY_AFTER_MS = 5 * 60_000;

const g = globalThis as {
  __spechubJiraSync?: { errors: Map<string, { message: string; at: number }>; inflight: Set<string> };
};
const state = (g.__spechubJiraSync ??= { errors: new Map(), inflight: new Set() });

/** Jira status the pipeline wants for a stage (null = leave the ticket alone). */
export function jiraTargetFor(stage: Stage): JiraTarget | null {
  switch (stage) {
    case "implement":
      return "inprogress";
    case "review":
    case "pr":
      return "review";
    case "done":
      return "done";
    default:
      return null;
  }
}

/** Jira status for a stage the user picked by hand (unlike the automatic one it does not depend on the implementation result). */
export function manualJiraTarget(stage: Stage): JiraTarget | null {
  switch (stage) {
    case "ticket":
      return "todo";
    case "implement":
      return "inprogress";
    case "review":
    case "pr":
      return "review";
    case "done":
      return "done";
    default:
      return null; // specs: no Jira status of its own
  }
}

/** Position of a Jira status in the pipeline: todo < in progress < review < done. */
export function statusRank(name: string, category: string, cfg: Pick<JiraSyncConfig, "review" | "done">): number {
  // "In review" = "In Review", "Todo" = "To Do" (GitHub Projects name their options freely).
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const n = norm(name);
  if (category === "done" || cfg.done.some((d) => norm(d) === n)) return RANK.done;
  if (cfg.review.some((r) => norm(r) === n)) return RANK.review;
  if (category === "indeterminate") return RANK.inprogress;
  return RANK.todo;
}

/** Latest sync problem of a ticket (cleared by the next successful sync). */
export function jiraSyncError(issueKey: string): string | null {
  return state.errors.get(errorKey(issueKey))?.message ?? null;
}

/** Issue keys can repeat across workspaces (different Jira instances). */
const errorKey = (issueKey: string) => `${currentWorkspace()}:${issueKey}`;

export interface SyncChange {
  id: string;
  projectId: string;
  issueKey: string;
  jiraSynced: string | null;
}

function noTransition(tracker: TicketTracker, from: string, target: JiraTarget, cfg: JiraSyncConfig): string {
  const names = namesFor(cfg, target).join(" / ");
  return tracker.kind === "github"
    ? `The Status field of the GitHub Project has no option for ${TARGET_LABEL[target]} (${names}) – add one or adjust the status names in Settings.`
    : `No transition from “${from}” to ${TARGET_LABEL[target]} (${names}) – check the status names in Settings.`;
}

async function run(change: SyncChange, target: JiraTarget, cfg: JiraSyncConfig) {
  const jira = await trackerForProject(change.projectId);
  const current = await jira.getIssueStatus(change.issueKey);
  const have = statusRank(current.name, current.category, cfg);
  const want = TARGET_RANK[target];
  // First sync of a ticket that was already worked on: never pull it backwards.
  const alreadyThere = have === want || (!change.jiraSynced && have > want);
  if (!alreadyThere) {
    const moved = await jira.transitionTo(change.issueKey, namesFor(cfg, target));
    if (!moved) throw new Error(noTransition(jira, current.name, target, cfg));
  }
  await db.specChange.update({ where: { id: change.id }, data: { jiraSynced: target } });
  state.errors.delete(errorKey(change.issueKey));
}

/**
 * Moves the Jira ticket of a change to `target` (once per target). Never throws – problems are remembered
 * (see jiraSyncError) and retried after a few minutes or when the pipeline reaches the next stage.
 */
export async function syncJiraStatus(change: SyncChange, target: JiraTarget): Promise<void> {
  if (change.jiraSynced === target || state.inflight.has(change.id)) return;
  const failed = state.errors.get(errorKey(change.issueKey));
  if (failed && Date.now() - failed.at < RETRY_AFTER_MS) return;
  state.inflight.add(change.id);
  try {
    const cfg = await getJiraSyncConfig();
    if (!cfg.enabled) return;
    await run(change, target, cfg);
  } catch (err) {
    if (err instanceof ConfigError) return; // tracker not connected – nothing to sync
    state.errors.set(errorKey(change.issueKey), { message: errorMessage(err), at: Date.now() });
    console.warn(`[spechub] Ticket status sync ${change.issueKey} → ${target} failed: ${errorMessage(err)}`);
  } finally {
    state.inflight.delete(change.id);
  }
}

/**
 * Moves a ticket to `target` right now, in either direction (a manual move on the board). Returns the problem instead of throwing;
 * { skipped } when the sync is switched off or Jira is not connected.
 */
export async function forceJiraStatus(projectId: string, issueKey: string, target: JiraTarget): Promise<{ ok: true; skipped?: string } | { ok: false; error: string }> {
  try {
    const cfg = await getJiraSyncConfig();
    if (!cfg.enabled) return { ok: true, skipped: "ticket status sync is switched off" };
    const jira = await trackerForProject(projectId);
    const current = await jira.getIssueStatus(issueKey);
    if (statusRank(current.name, current.category, cfg) === TARGET_RANK[target]) return { ok: true };
    const moved = await jira.transitionTo(issueKey, namesFor(cfg, target));
    if (!moved) return { ok: false, error: noTransition(jira, current.name, target, cfg) };
    return { ok: true };
  } catch (err) {
    if (err instanceof ConfigError) return { ok: true, skipped: "the ticket tracker is not connected" };
    return { ok: false, error: errorMessage(err) };
  }
}

/** Event hook: sync right after something happened (publish) without waiting for the overview. */
export function syncJiraStatusLater(specChangeId: string, target: JiraTarget): void {
  void db.specChange
    .findUnique({ where: { id: specChangeId }, select: { id: true, projectId: true, issueKey: true, jiraSynced: true } })
    .then((c) => {
      if (!c) return;
      // A new stage supersedes an earlier failure.
      state.errors.delete(errorKey(c.issueKey));
      return syncJiraStatus(c, target);
    })
    .catch(() => {});
}
