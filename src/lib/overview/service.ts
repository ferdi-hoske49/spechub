import "server-only";
import { currentWorkspace } from "@/lib/workspace-context";
import { db } from "@/lib/db";
import { AppError, ConfigError, errorMessage } from "@/lib/errors";
import { trackerFor, trackerProblem, type TicketTracker } from "@/lib/tickets/tracker";
import { issueKeysIn } from "@/lib/jira/keys";
import type { BoardTickets, TicketSummary } from "@/lib/jira/types";
import { jiraSyncError, jiraTargetFor, manualJiraTarget, statusRank, syncJiraStatus } from "@/lib/jira/sync";
import { listProjects, type ProjectView } from "@/lib/projects";
import { authorStatusOf } from "@/lib/review/author";
import { listMyMergeRequests } from "@/lib/review/service";
import type { MergeRequestInbox, MergeRequestListItem } from "@/lib/review/types";
import { getJiraSyncConfig, type JiraSyncConfig } from "@/lib/settings";
import { isScmKind, scmFor, type ScmKind } from "@/lib/scm";
import { listChangesForOverview } from "@/lib/specs/service";
import type { SpecStatus } from "@/lib/specs/types";
import { overviewTasks } from "@/lib/local/repos";
import { adoptionProblem, adoptStartedTickets, ticketBranches } from "./adopt";
import type { WorkspaceId } from "@/lib/workspaces";
import { STAGES, type OverviewCard, type OverviewPr, type OverviewProject, type OverviewView, type Stage } from "./types";

type ChangeRow = Awaited<ReturnType<typeof listChangesForOverview>>[number];

/* ------------------------------------------------------------------ */
/* Live pull/merge request state (cached – the page polls)             */
/* ------------------------------------------------------------------ */

const OPEN_TTL_MS = 60_000;
const FINAL_TTL_MS = 10 * 60_000;

interface LivePr {
  state: OverviewPr["state"];
  draft: boolean;
  author: OverviewPr["author"];
  at: number;
}

const g = globalThis as {
  __spechubPrLive?: Map<string, LivePr>;
  __spechubTitles?: Map<string, { summary: string; status: string | null; at: number }>;
  __spechubBoards?: Map<string, { value: BoardTickets; at: number }>;
};
const prCache = (g.__spechubPrLive ??= new Map());
const titleCache = (g.__spechubTitles ??= new Map());
const boardCache = (g.__spechubBoards ??= new Map());
const BOARD_TTL_MS = 45_000;

/** Board tickets, cached briefly – the overview polls while agents are running. */
async function boardTickets(tracker: TicketTracker, project: ProjectView): Promise<BoardTickets> {
  const key = `${project.id}:${project.tracker}:${project.tracker === "github" ? project.githubProjectId : project.jiraBoardId}:${project.onlyMyTickets}`;
  const hit = boardCache.get(key);
  if (hit && Date.now() - hit.at < BOARD_TTL_MS) return hit.value;
  const value = await tracker.getBoardTickets({ onlyMine: project.onlyMyTickets });
  boardCache.set(key, { value, at: Date.now() });
  return value;
}

async function loadPr(provider: ScmKind, repository: string, number: number): Promise<LivePr> {
  const scm = await scmFor(provider);
  const mr = await scm.getMergeRequest(repository, number);
  const state: LivePr["state"] = mr.state === "merged" ? "merged" : mr.state === "open" || mr.state === "opened" ? "open" : "closed";
  // Where it stands for me as the author: feedback to address, waiting for (re-)review, approved.
  const author = state === "open" ? await authorStatusOf(mr).catch(() => null) : null;
  return { state, draft: mr.draft, author, at: Date.now() };
}

async function livePr(provider: ScmKind, repository: string, number: number, url: string | null): Promise<OverviewPr> {
  const key = `${currentWorkspace()}:${provider}:${repository.toLowerCase()}#${number}`;
  let live = prCache.get(key);
  const ttl = live && live.state !== "open" ? FINAL_TTL_MS : OPEN_TTL_MS;
  if (!live || Date.now() - live.at > ttl) {
    live = await loadPr(provider, repository, number);
    prCache.set(key, live);
  }
  return { provider, repository, number, url: url ?? "", state: live.state, draft: live.draft, author: live.author, linked: false };
}

const unknownPr = (provider: ScmKind, repository: string, number: number, url: string | null): OverviewPr => ({
  provider,
  repository,
  number,
  url: url ?? "",
  state: "unknown",
  draft: false,
  author: null,
  linked: false,
});

/** An open request of mine from the Review inbox (found by the ticket key in its branch). */
const inboxPr = (m: MergeRequestListItem): OverviewPr => ({
  provider: m.provider,
  repository: m.repository,
  number: m.number,
  url: m.url,
  state: "open",
  draft: m.draft,
  author: m.authorStatus ?? null,
  linked: true,
});

const prId = (p: { provider: string; repository: string; number: number }) => `${p.provider}:${p.repository.toLowerCase()}#${p.number}`;
const mrRef = (p: { provider: string; number: number }) => `${p.provider === "gitlab" ? "!" : "#"}${p.number}`;

/* ------------------------------------------------------------------ */
/* Stage of a ticket                                                   */
/* ------------------------------------------------------------------ */

interface StageInfo {
  stage: Stage;
  attention: boolean;
  note: string | null;
}

/** Per repository of the change (those with a feature branch): its task progress and pull/merge request. */
interface TargetInfo {
  tasks: { complete: number; total: number; humanOpen: number } | null;
  pr: OverviewPr | null;
}

/** Task progress over the repositories of a change (null when none has a task list). */
function sumTasks(targets: TargetInfo[]): TargetInfo["tasks"] {
  if (!targets.some((t) => t.tasks)) return null;
  return targets.reduce(
    (a, t) => ({ complete: a.complete + (t.tasks?.complete ?? 0), total: a.total + (t.tasks?.total ?? 0), humanOpen: a.humanOpen + (t.tasks?.humanOpen ?? 0) }),
    { complete: 0, total: 0, humanOpen: 0 },
  );
}

function stageOf(change: ChangeRow, targets: TargetInfo[]): StageInfo {
  const status = change.status as SpecStatus;

  if (status !== "PUBLISHED") {
    if (status === "ERROR") return { stage: "specs", attention: true, note: change.error ?? "Spec generation failed" };
    if (status === "GENERATING") return { stage: "specs", attention: false, note: "Agent is writing the specs" };
    return { stage: "specs", attention: false, note: change.valid === false ? "Validation failed – refine the specs" : "Specs drafted – review and publish" };
  }

  // A change spans one or more repositories; each has its own feature branch, tasks and PR/MR.
  const prs = targets.map((t) => t.pr).filter((p): p is OverviewPr => !!p);
  const count = targets.length;
  const merged = prs.filter((p) => p.state === "merged");
  if (count > 0 && merged.length === count) return { stage: "done", attention: false, note: null };

  // Released = merged, or open and no longer a draft. Everything released and something still open → colleagues review.
  const open = prs.filter((p) => p.state === "open" && !p.draft);
  if (open.length && merged.length + open.length === count) return { stage: "pr", ...prNote(open, merged.length, count) };

  // Implemented = every repository has all its tasks ticked off (without a task list: a pull request exists).
  const finished = (t: TargetInfo) => (t.tasks && t.tasks.total > 0 ? t.tasks.complete === t.tasks.total : !!t.pr);
  const sum = sumTasks(targets) ?? { complete: 0, total: 0, humanOpen: 0 };
  if (!count || !targets.every(finished)) {
    const forYou = `${sum.humanOpen} task${sum.humanOpen === 1 ? "" : "s"} for you`;
    // Only the developer's [human] tasks are left: the ticket waits for them, not for Claude Code.
    if (sum.humanOpen && sum.total - sum.complete === sum.humanOpen) return { stage: "implement", attention: true, note: `Agent tasks done – ${forYou} left` };
    const note = sum.total ? `${sum.complete} of ${sum.total} tasks done${sum.humanOpen ? ` · ${forYou}` : ""}` : "Specs published – hand it to Claude Code";
    return { stage: "implement", attention: false, note };
  }

  const drafts = prs.filter((p) => p.state === "open" && p.draft).length;
  const closed = prs.filter((p) => p.state === "closed").length;
  const unknown = prs.filter((p) => p.state === "unknown").length;
  const withoutPr = count - prs.length;
  const note = unknown
    ? "PR status could not be loaded"
    : closed
      ? `${closed} pull request${closed === 1 ? " was" : "s were"} closed without merging`
      : withoutPr
        ? `All tasks done – review the changes, then open ${withoutPr > 1 || count > 1 ? `the pull request${withoutPr === 1 ? "" : "s"}` : "the pull request"}`
        : `${drafts} draft pull request${drafts === 1 ? "" : "s"} – review ${drafts === 1 ? "it" : "them"}, then mark ready`;
  return { stage: "review", attention: false, note };
}

/** What the open (non-draft) requests of a ticket wait for: my answer to feedback, the reviewers, or the merge. */
function prNote(open: OverviewPr[], merged: number, count: number): { attention: boolean; note: string } {
  const suffix = open.length > 1 ? ` (${open.length} PRs open${merged ? `, ${merged} merged` : ""})` : merged ? ` (${merged} of ${count} merged)` : "";
  const feedback = open.filter((p) => p.author?.state === "feedback");
  if (feedback.length) {
    const n = feedback.reduce((x, p) => x + (p.author?.openThreads ?? 0), 0);
    const by = [...new Set(feedback.flatMap((p) => p.author?.changesRequestedBy ?? []))];
    const what = n ? `${n} open comment${n === 1 ? "" : "s"}` : `Changes requested${by.length ? ` by ${by.join(", ")}` : ""}`;
    return { attention: true, note: `${what} – address them and push${suffix}` };
  }
  if (open.every((p) => p.author?.state === "approved")) {
    const by = [...new Set(open.flatMap((p) => p.author?.approvedBy ?? []))];
    return { attention: false, note: `Approved${by.length ? ` by ${by.join(", ")}` : ""} – ready to merge${suffix}` };
  }
  const again = open.filter((p) => p.author?.state === "re-review");
  if (again.length) {
    const pushed = again.some((p) => p.author?.pushedAfterFeedback);
    const left = again.reduce((x, p) => x + (p.author?.openThreads ?? 0), 0);
    return { attention: false, note: `${pushed ? "Changes pushed" : "Feedback answered"} – waiting for re-review${left ? ` · ${left} thread${left === 1 ? "" : "s"} still open` : ""}${suffix}` };
  }
  return { attention: false, note: `Waiting for review${suffix}` };
}

/** Stage of a ticket that is only known through open requests of mine (no SpecHub change): drafts → Review, released → Pull request. */
function stageOfRequests(prs: OverviewPr[]): StageInfo {
  const released = prs.filter((p) => !p.draft);
  if (released.length) return { stage: "pr", ...prNote(released, 0, prs.length) };
  return { stage: "review", attention: false, note: prs.length > 1 ? `${prs.length} draft pull requests – mark them ready for review` : "Draft pull request – mark it ready for review" };
}

/* ------------------------------------------------------------------ */
/* Linking requests to tickets by branch name                          */
/* ------------------------------------------------------------------ */

/** An open request of mine, assigned to a project and (if its branch names one) to a ticket. */
interface LinkedMr {
  mr: MergeRequestListItem;
  issueKey: string | null;
}

/**
 * Assigns my open requests to the projects: a branch with a ticket key of a project (known from its board and changes) links the
 * request to that ticket – preferring the project that owns the repository; requests without one are shown on their own in the
 * project that owns the repository. Requests SpecHub opened for a change are already tracked there and skipped.
 */
function linkRequests(loaded: LoadedProject[], authored: MergeRequestListItem[]): Map<string, LinkedMr[]> {
  const out = new Map<string, LinkedMr[]>(loaded.map((l) => [l.project.id, []]));
  const owner = new Map<string, string>();
  for (const l of loaded) for (const r of l.project.repositories) if (!owner.has(`${r.provider}:${r.fullName.toLowerCase()}`)) owner.set(`${r.provider}:${r.fullName.toLowerCase()}`, l.project.id);
  const tracked = new Set<string>();
  for (const l of loaded) for (const c of l.changes) for (const r of c.repos) if (r.mrNumber) tracked.add(prId({ provider: r.provider, repository: r.fullName, number: r.mrNumber }));
  const prefixes = new Map(loaded.map((l) => [l.project.id, l.prefixes]));

  for (const mr of authored) {
    if (tracked.has(prId(mr))) continue;
    const repoOwner = owner.get(`${mr.provider}:${mr.repository.toLowerCase()}`) ?? null;
    let placed = false;
    for (const key of issueKeysIn(mr.sourceBranch)) {
      const prefix = key.slice(0, key.lastIndexOf("-"));
      const candidates = loaded.filter((l) => prefixes.get(l.project.id)?.has(prefix)).map((l) => l.project.id);
      if (!candidates.length) continue;
      const projectId = repoOwner && candidates.includes(repoOwner) ? repoOwner : candidates[0];
      out.get(projectId)!.push({ mr, issueKey: key });
      placed = true;
      break;
    }
    if (!placed && repoOwner) out.get(repoOwner)!.push({ mr, issueKey: null });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Tickets                                                             */
/* ------------------------------------------------------------------ */

async function ticketTitle(jira: TicketTracker | null, key: string, known: Map<string, TicketSummary>): Promise<{ summary: string | null; status: string | null }> {
  const cacheKey = `${currentWorkspace()}:${key}`;
  const t = known.get(key);
  if (t) {
    titleCache.set(cacheKey, { summary: t.summary, status: t.status, at: Date.now() });
    return { summary: t.summary, status: t.status };
  }
  const hit = titleCache.get(cacheKey);
  if (hit && Date.now() - hit.at < FINAL_TTL_MS) return { summary: hit.summary, status: hit.status };
  if (!jira) return { summary: hit?.summary ?? null, status: hit?.status ?? null };
  try {
    const issue = await jira.getIssue(key);
    titleCache.set(cacheKey, { summary: issue.summary, status: issue.status, at: Date.now() });
    return { summary: issue.summary, status: issue.status };
  } catch {
    return { summary: hit?.summary ?? null, status: hit?.status ?? null };
  }
}

const MAX_DONE_FROM_JIRA = 10;

const STAGE_LABEL: Record<Stage, string> = { ticket: "Ticket", specs: "Specs", implement: "Implement", review: "Review", pr: "Pull request", done: "Merged" };

const jiraUrl = (jira: TicketTracker | null, key: string) => jira?.browseUrl(key) ?? null;

/** A project with its SpecHub changes and (live) board – Jira or GitHub Project. */
interface LoadedProject {
  project: ProjectView;
  /** The project's ticket source (null = not connected). */
  tracker: TicketTracker | null;
  changes: ChangeRow[];
  tickets: BoardTickets | null;
  /** Jira could not be loaded (only the "Ticket" column and the titles are missing then). */
  error: string | null;
  /** Ticket key prefixes of the project (FITUT, DEVHUB, …) – a branch is only linked to keys of these. */
  prefixes: Set<string>;
  /** Ticket key → branches with the key in their name (work started outside SpecHub). */
  branches: Map<string, { repository: string; branch: string }[]>;
}

async function loadProject(project: ProjectView, syncCfg: JiraSyncConfig): Promise<LoadedProject> {
  let changes = await listChangesForOverview(project.id);
  const { jira, jiraProblem } = await trackerOrNull(project);
  let tickets: BoardTickets | null = null;
  let error: string | null = jiraProblem;
  if (jira && project.boardName) {
    try {
      tickets = await boardTickets(jira, project);
    } catch (err) {
      error = errorMessage(err);
    }
  } else if (jira) {
    error = project.tracker === "github" ? "No GitHub Project selected for this project." : "No Jira board selected for this project.";
  }
  // Board tickets started without SpecHub (a branch carries the key): take over specs, branch and pull/merge request once.
  const tracked = new Set(changes.map((c) => c.issueKey));
  const candidates = (tickets?.groups ?? [])
    .filter((grp) => grp.kind === "active" || grp.kind === "board")
    .flatMap((grp) => grp.issues)
    .filter((t) => !tracked.has(t.key) && statusRank(t.status, t.statusCategory, syncCfg) < 3)
    .map((t) => t.key);
  if (await adoptStartedTickets(project, [...new Set(candidates)]).catch(() => false)) changes = await listChangesForOverview(project.id);
  const branches = project.repositories.length ? await ticketBranches(project).catch(() => new Map()) : new Map();
  const prefixes = new Set<string>();
  const add = (key: string) => key.includes("-") && prefixes.add(key.slice(0, key.lastIndexOf("-")).toUpperCase());
  for (const c of changes) add(c.issueKey);
  for (const grp of tickets?.groups ?? []) for (const i of grp.issues) add(i.key);
  return { project, tracker: jira, changes, tickets, error, prefixes, branches };
}

async function projectCards(
  loaded: LoadedProject,
  syncCfg: JiraSyncConfig,
  linked: LinkedMr[],
): Promise<{ cards: OverviewCard[]; info: OverviewProject; warnings: string[] }> {
  const { project, changes, tickets, error, tracker: jira } = loaded;
  const warnings: string[] = [];
  const known = new Map<string, TicketSummary>();
  for (const grp of tickets?.groups ?? []) for (const i of grp.issues) known.set(i.key, i);

  // My open requests whose branch names a ticket of this project (not opened through SpecHub).
  const linkedByKey = new Map<string, OverviewPr[]>();
  for (const l of linked) if (l.issueKey) linkedByKey.set(l.issueKey, [...(linkedByKey.get(l.issueKey) ?? []), inboxPr(l.mr)]);
  const linkedUpdated = new Map<string, string>();
  for (const l of linked) if (l.issueKey && (linkedUpdated.get(l.issueKey) ?? "") < l.mr.updatedAt) linkedUpdated.set(l.issueKey, l.mr.updatedAt);

  const cards: OverviewCard[] = await Promise.all(
    changes.map(async (change): Promise<OverviewCard> => {
      const rows = change.repos.filter((r) => r.branch).sort((a, b) => a.fullName.localeCompare(b.fullName));
      const published = change.status === "PUBLISHED";
      const targets: TargetInfo[] = await Promise.all(
        rows.map(async (r): Promise<TargetInfo> => {
          const provider: ScmKind = isScmKind(r.provider) ? r.provider : "github";
          const tasks = published ? await overviewTasks({ provider, fullName: r.fullName, branch: r.branch!, changeId: change.changeId }).catch(() => null) : null;
          let pr: OverviewPr | null = null;
          if (published && r.mrNumber) {
            try {
              pr = await livePr(provider, r.fullName, r.mrNumber, r.mrUrl);
            } catch (err) {
              if (!(err instanceof ConfigError)) warnings.push(`${r.fullName} #${r.mrNumber}: ${errorMessage(err)}`);
              pr = unknownPr(provider, r.fullName, r.mrNumber, r.mrUrl);
            }
          }
          return { tasks: tasks ? { complete: tasks.complete, total: tasks.total, humanOpen: tasks.human.total - tasks.human.complete } : null, pr };
        }),
      );
      // Requests of mine found by branch name in further repositories count like the change's own ones.
      const extra = linkedByKey.get(change.issueKey) ?? [];
      if (published) targets.push(...extra.map((pr): TargetInfo => ({ tasks: null, pr })));
      const prs = [...targets.map((t) => t.pr).filter((p): p is OverviewPr => !!p), ...(published ? [] : extra)];
      const info = stageOf(change, targets);
      const taskSum = sumTasks(targets);
      const title = await ticketTitle(jira, change.issueKey, known);
      return {
        id: `${project.id}:${change.issueKey}`,
        projectId: project.id,
        projectName: project.name,
        issueKey: change.issueKey,
        summary: title.summary,
        jiraStatus: title.status,
        stage: info.stage,
        derivedStage: info.stage,
        manual: false,
        jiraUrl: jiraUrl(jira, change.issueKey),
        specStatus: change.status as SpecStatus,
        tasks: taskSum,
        running: change.running,
        attention: info.attention,
        note: info.note,
        prs,
        reviewRequest: null,
        mrOnly: false,
        fromJira: false,
        jiraProblem: null,
        updatedAt: change.updatedAt.toISOString(),
      };
    }),
  );
  for (const c of changes) linkedByKey.delete(c.issueKey);

  /** A ticket without specs that has open requests of mine: placed by them instead of its Jira status. */
  const linkedCard = (key: string, title: { summary: string | null; status: string | null }, prs: OverviewPr[]): OverviewCard => {
    const info = stageOfRequests(prs);
    return {
      id: `${project.id}:${key}`,
      projectId: project.id,
      projectName: project.name,
      issueKey: key,
      summary: title.summary,
      jiraStatus: title.status,
      stage: info.stage,
      derivedStage: info.stage,
      manual: false,
      jiraUrl: jiraUrl(jira, key),
      specStatus: null,
      tasks: null,
      running: false,
      attention: info.attention,
      note: info.note,
      prs,
      reviewRequest: null,
      mrOnly: false,
      fromJira: true,
      jiraProblem: null,
      updatedAt: linkedUpdated.get(key) ?? null,
    };
  };

  // Tickets without specs are placed by their Jira status: To Do / Ready → Ticket, In Progress → Implement,
  // In Review → Review, Done → Merged (the ten most recent).
  const started = new Set(changes.map((c) => c.issueKey));
  const ticketCards: OverviewCard[] = [];
  for (const grp of tickets?.groups ?? []) {
    if (grp.kind !== "active" && grp.kind !== "board") continue;
    for (const t of grp.issues) {
      if (started.has(t.key)) continue;
      started.add(t.key);
      const prs = linkedByKey.get(t.key);
      if (prs) {
        cards.push(linkedCard(t.key, { summary: t.summary, status: t.status }, prs));
        linkedByKey.delete(t.key);
        continue;
      }
      const rank = statusRank(t.status, t.statusCategory, syncCfg);
      // A pushed ticket branch without specs: the work is under way even when Jira still says To Do.
      const branches = rank < 3 ? (loaded.branches.get(t.key) ?? []) : [];
      const stage: Stage = rank >= 3 ? "done" : rank === 2 ? "review" : rank === 1 || branches.length ? "implement" : "ticket";
      const branchNote = branches.length
        ? `Branch ${branches.map((b) => b.branch).join(", ")} – ${adoptionProblem(project.id, t.key) ?? "no specs in SpecHub"}`
        : null;
      ticketCards.push({
        id: `${project.id}:${t.key}`,
        projectId: project.id,
        projectName: project.name,
        issueKey: t.key,
        summary: t.summary,
        jiraStatus: t.status,
        stage,
        derivedStage: stage,
        manual: false,
        jiraUrl: jiraUrl(jira, t.key),
        specStatus: null,
        tasks: null,
        running: false,
        attention: false,
        note: branchNote ?? (stage === "ticket" ? null : `${jira?.label ?? "Ticket"} status: ${t.status} – no specs in SpecHub`),
        prs: [],
        reviewRequest: null,
        mrOnly: false,
        fromJira: true,
        jiraProblem: null,
        updatedAt: t.updated,
      });
    }
  }
  const doneFromJira = ticketCards.filter((c) => c.stage === "done").sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const dropped = new Set(doneFromJira.slice(MAX_DONE_FROM_JIRA).map((c) => c.id));
  cards.push(...ticketCards.filter((c) => !dropped.has(c.id)));

  // Linked tickets that are not in the active sprint (or not mine): they still have a request open, so they are in flight.
  cards.push(...(await Promise.all([...linkedByKey].map(async ([key, prs]) => linkedCard(key, await ticketTitle(jira, key, known), prs)))));

  // Requests of mine in the project's repositories whose branch names no ticket.
  for (const l of linked) {
    if (l.issueKey) continue;
    const pr = inboxPr(l.mr);
    const info = stageOfRequests([pr]);
    cards.push({
      id: `mr:${prId(pr)}`,
      projectId: project.id,
      projectName: project.name,
      issueKey: mrRef(pr),
      summary: l.mr.title,
      jiraStatus: null,
      stage: info.stage,
      derivedStage: info.stage,
      manual: false,
      jiraUrl: null,
      specStatus: null,
      tasks: null,
      running: false,
      attention: info.attention,
      note: info.note,
      prs: [pr],
      reviewRequest: null,
      mrOnly: true,
      fromJira: false,
      jiraProblem: null,
      updatedAt: l.mr.updatedAt,
    });
  }

  // Manual placement: holds while the derived stage is unchanged; tickets that are not on the board any more are added.
  const overrides = await db.ticketOverride.findMany({ where: { projectId: project.id } });
  const staleOverrides: string[] = [];
  for (const ov of overrides) {
    let card = cards.find((c) => c.issueKey === ov.issueKey && !c.mrOnly);
    if (!card) {
      const title = await ticketTitle(jira, ov.issueKey, known);
      card = {
        id: `${project.id}:${ov.issueKey}`,
        projectId: project.id,
        projectName: project.name,
        issueKey: ov.issueKey,
        summary: title.summary,
        jiraStatus: title.status,
        stage: ov.baseStage as Stage,
        derivedStage: ov.baseStage as Stage,
        manual: false,
        jiraUrl: jiraUrl(jira, ov.issueKey),
        specStatus: null,
        tasks: null,
        running: false,
        attention: false,
        note: null,
        prs: [],
        reviewRequest: null,
        mrOnly: false,
        fromJira: true,
        jiraProblem: null,
        updatedAt: ov.updatedAt.toISOString(),
      };
      cards.push(card);
    }
    if (ov.baseStage !== card.derivedStage || !STAGES.includes(ov.stage as Stage)) {
      staleOverrides.push(ov.id);
      continue;
    }
    if (ov.stage !== card.derivedStage) {
      card.stage = ov.stage as Stage;
      card.manual = true;
      // Moved to Merged by hand: the archive clock starts now, not at the last change of the ticket.
      if (ov.stage === "done" && (card.updatedAt ?? "") < ov.updatedAt.toISOString()) card.updatedAt = ov.updatedAt.toISOString();
      card.attention = false;
      card.note = `Moved by hand – automatically it would be in ${STAGE_LABEL[card.derivedStage]}`;
    }
  }
  if (staleOverrides.length) void db.ticketOverride.deleteMany({ where: { id: { in: staleOverrides } } }).catch(() => {});

  // Jira follows the pipeline (once per stage; runs in the background, problems show up on the next poll).
  if (syncCfg.enabled) {
    for (const card of cards) {
      const change = changes.find((c) => c.issueKey === card.issueKey);
      if (!change) continue;
      const target = card.manual ? manualJiraTarget(card.stage) : jiraTargetFor(card.stage);
      if (target) void syncJiraStatus({ id: change.id, projectId: project.id, issueKey: change.issueKey, jiraSynced: change.jiraSynced }, target);
      card.jiraProblem = jiraSyncError(card.issueKey);
    }
  }

  for (const card of cards) card.tracker = project.tracker;
  return { cards, info: { id: project.id, name: project.name, tracker: project.tracker, error }, warnings };
}

/** Pull/merge requests of others waiting for my review, limited to the repositories of the workspace's projects. */
async function reviewRequestCards(projects: ProjectView[], inbox: MergeRequestInbox): Promise<{ cards: OverviewCard[]; warnings: string[] }> {
  if (!projects.length) return { cards: [], warnings: [] };
  const owner = new Map<string, ProjectView>();
  for (const p of projects) for (const r of p.repositories) if (!owner.has(`${r.provider}:${r.fullName.toLowerCase()}`)) owner.set(`${r.provider}:${r.fullName.toLowerCase()}`, p);
  try {
    const warnings = inbox.providers.filter((p) => p.error).map((p) => `${p.provider === "gitlab" ? "GitLab" : "GitHub"}: ${p.error}`);
    const cards: OverviewCard[] = [];
    for (const m of inbox.reviewRequested) {
      const project = owner.get(`${m.provider}:${m.repository.toLowerCase()}`);
      if (!project) continue;
      const mine = m.myState === "to-review" || m.myState === "updated" || !m.myState;
      cards.push({
        id: `mr:${m.provider}:${m.repository}#${m.number}`,
        projectId: project.id,
        projectName: project.name,
        issueKey: `${m.provider === "gitlab" ? "!" : "#"}${m.number}`,
        summary: m.title,
        jiraStatus: null,
        // My turn → Review; sent back to the author (or approved) → Pull request until they push again.
        stage: mine ? "review" : "pr",
        derivedStage: mine ? "review" : "pr",
        manual: false,
        jiraUrl: null,
        specStatus: null,
        tasks: null,
        running: m.review?.status === "RUNNING",
        attention: m.myState === "updated",
        note: null,
        prs: [],
        reviewRequest: { provider: m.provider, repository: m.repository, number: m.number, url: m.url, author: m.author, draft: m.draft, review: m.review, state: m.myState ?? "to-review" },
        mrOnly: false,
        fromJira: false,
        jiraProblem: null,
        updatedAt: m.updatedAt,
      });
    }
    return { cards, warnings };
  } catch (err) {
    return { cards: [], warnings: [`Review requests: ${errorMessage(err)}`] };
  }
}

/** My open requests and those waiting for my review (cached in the review service); null if they cannot be listed. */
async function inboxOrNull(): Promise<{ inbox: MergeRequestInbox | null; warning: string | null }> {
  try {
    return { inbox: await listMyMergeRequests(), warning: null };
  } catch (err) {
    return { inbox: null, warning: `Pull/merge requests: ${errorMessage(err)}` };
  }
}

/** The project's ticket source – Jira board or GitHub Project (null + the reason when it is not connected). */
async function trackerOrNull(project: ProjectView): Promise<{ jira: TicketTracker | null; jiraProblem: string | null }> {
  try {
    return { jira: await trackerFor(project), jiraProblem: null };
  } catch (err) {
    return { jira: null, jiraProblem: trackerProblem(project, err) };
  }
}

export async function buildOverview(workspace: WorkspaceId): Promise<OverviewView> {
  const projects = await listProjects(workspace);
  const syncCfg = await getJiraSyncConfig();
  const [loaded, { inbox, warning }] = await Promise.all([Promise.all(projects.map((p) => loadProject(p, syncCfg))), inboxOrNull()]);
  const linked = linkRequests(loaded, inbox?.authored ?? []);
  const parts = await Promise.all(loaded.map((l) => projectCards(l, syncCfg, linked.get(l.project.id) ?? [])));
  const warnings = parts.flatMap((p) => p.warnings);
  const { cards: requested, warnings: requestWarnings } = inbox ? await reviewRequestCards(projects, inbox) : { cards: [], warnings: warning ? [warning] : [] };
  return {
    workspace,
    projects: parts.map((p) => p.info),
    cards: [...parts.flatMap((p) => p.cards), ...requested],
    warnings: [...new Set([...warnings, ...requestWarnings])],
    loadedAt: new Date().toISOString(),
  };
}

/** Stage of one ticket (for the ticket page): the manual stage if set, else where the pipeline / Jira status puts it. */
export async function buildTicketStage(projectId: string, issueKey: string): Promise<{ stage: Stage; derivedStage: Stage; manual: boolean; jiraStatus: string | null }> {
  const key = issueKey.toUpperCase();
  const projects = await listProjects(currentWorkspace());
  const project = projects.find((p) => p.id === projectId);
  if (!project) throw new AppError("Project not found.", 404);
  const syncCfg = await getJiraSyncConfig();
  // Links are assigned across all projects of the workspace, exactly like on the board.
  const [loaded, { inbox }] = await Promise.all([Promise.all(projects.map((p) => loadProject(p, syncCfg))), inboxOrNull()]);
  const linked = linkRequests(loaded, inbox?.authored ?? []);
  const own = loaded.find((l) => l.project.id === projectId)!;
  const jira = own.tracker;
  const { cards } = await projectCards(own, syncCfg, linked.get(projectId) ?? []);
  const card = cards.find((c) => c.issueKey === key && !c.mrOnly);
  if (card) return { stage: card.stage, derivedStage: card.derivedStage, manual: card.manual, jiraStatus: card.jiraStatus };
  // Not on the board (e.g. Done long ago): place it by its Jira status like the board does.
  const title = await ticketTitle(jira, key, new Map());
  const rank = title.status ? statusRank(title.status, "", syncCfg) : 0;
  const stage: Stage = rank >= 3 ? "done" : rank === 2 ? "review" : rank === 1 ? "implement" : "ticket";
  return { stage, derivedStage: stage, manual: false, jiraStatus: title.status };
}
