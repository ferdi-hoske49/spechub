"use client";

import { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Circle,
  Copy,
  ExternalLink,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  ListChecks,
  Loader2,
  Terminal,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, fetcher } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import { SCM_LABEL } from "@/lib/scm/types";
import { timeAgo } from "@/components/reviews/review-meta";
import { BranchSync } from "@/components/local/branch-sync";
import type { ImplementLocalView, RepoLocalView, TaskItem, TasksView } from "@/lib/local/types";

/**
 * What Claude Code is asked to do (single line, no characters the shell would interpret inside double quotes):
 * OpenSpec's own apply command when the repository has OpenSpec's Claude integration, otherwise a written-out prompt.
 * Fetching and switching the branch is not part of it – the "Check out branch" button does that.
 */
function claudePrompt(changeId: string, repo: RepoLocalView, allRepos: RepoLocalView[]) {
  const others = allRepos.filter((r) => r.key !== repo.key).map((r) => r.fullName);
  return [
    repo.applyCommand
      ? `${repo.applyCommand} ${changeId}`
      : [
          `Implement the OpenSpec change openspec/changes/${changeId} in this repository.`,
          "Read proposal.md, design.md, the spec deltas and tasks.md first.",
          "Work through tasks.md in order and tick off each task (- [x]) as soon as it is done.",
        ].join(" "),
    "Tasks tagged [human] are mine: do not do them and do not tick them off – skip them, and if the next tasks depend on an open one, stop and tell me which.",
    "Run the build, lint and tests of the project and fix what breaks.",
    "Commit the work in small commits with clear messages and do not push – I push from SpecHub.",
    others.length ? `The change spans more repositories (${others.join(", ")}) – only implement the parts that belong to this one.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function claudeCommand(changeId: string, repo: RepoLocalView, all: RepoLocalView[], dir: string) {
  return `cd "${dir}" && claude "${claudePrompt(changeId, repo, all)}"`;
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error("Could not access the clipboard");
  }
}

export function ImplementPanel({ specUrl, onCreateMr, creatingMr, busy }: { specUrl: string; onCreateMr: () => void; creatingMr: boolean; busy: boolean }) {
  const { data, error, isLoading, mutate } = useSWR<ImplementLocalView>(`${specUrl}/implement/local`, fetcher, {
    revalidateOnFocus: true,
    refreshInterval: 10_000, // follows Claude Code while it ticks off tasks and commits
    shouldRetryOnError: false,
  });

  if (error && !data) {
    return (
      <section className="rounded-xl border bg-card p-4 text-sm text-red-600 shadow-xs">{error.message}</section>
    );
  }
  if (!data) {
    return (
      <section className="flex items-center gap-2 rounded-xl border bg-card p-4 text-sm text-muted-foreground shadow-xs">
        <Loader2 className={cn("size-4", isLoading && "animate-spin")} /> Reading the feature branch…
      </section>
    );
  }

  const total = data.repos.reduce((n, r) => n + (r.tasks?.total ?? 0), 0);
  const complete = data.repos.reduce((n, r) => n + (r.tasks?.complete ?? 0), 0);
  const missingMr = data.repos.some((r) => !r.mrUrl);
  const humanOpen = data.repos.reduce((n, r) => n + ((r.tasks?.human.total ?? 0) - (r.tasks?.human.complete ?? 0)), 0);
  const hasWork = data.repos.some((r) => (r.local?.commits.length ?? 0) > 0 || (r.tasks?.complete ?? 0) > 0);

  return (
    <div className="space-y-5">
      <Card className="flex flex-wrap items-center gap-3">
        <Terminal className="size-5 text-violet-600" />
        <div className="min-w-48 flex-1 space-y-1.5">
          <div>
            <div className="font-medium">Implement with Claude Code</div>
            <div className="text-xs text-muted-foreground">
              Check the feature branch out, run the command in your terminal and let Claude Code work through the tasks. This page follows along.
            </div>
          </div>
          {total > 0 && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <div className="h-1.5 max-w-md flex-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${(complete / total) * 100}%` }} />
              </div>
              <span className="tabular-nums">
                {complete}/{total} tasks{data.repos.length > 1 ? ` in ${data.repos.length} repositories` : ""}
              </span>
            </div>
          )}
          {humanOpen > 0 && (
            <div className="flex items-center gap-1.5 text-xs font-medium text-violet-700 dark:text-violet-300">
              <UserRound className="size-3.5" />
              {humanOpen} open task{humanOpen === 1 ? " needs" : "s need"} you – Claude Code skips [human] tasks, tick them off here once done.
            </div>
          )}
        </div>
        {missingMr && (
          <Button size="sm" variant="outline" onClick={onCreateMr} disabled={busy || creatingMr || !hasWork} title={hasWork ? "Open a draft pull / merge request from the feature branch" : "Nothing to open yet – no commits or finished tasks"}>
            {creatingMr ? <Loader2 className="animate-spin" /> : <GitPullRequest />} Create draft PR{data.repos.length > 1 ? "s" : ""}
          </Button>
        )}
      </Card>
      {data.repos.map((r) => (
        <RepoSection key={r.key} repo={r} all={data.repos} changeId={data.changeId} specUrl={specUrl} onChanged={() => mutate()} />
      ))}
    </div>
  );
}

function Card({ className, children }: { className?: string; children: React.ReactNode }) {
  return <section className={cn("min-w-0 rounded-xl border bg-card p-4 shadow-xs", className)}>{children}</section>;
}

/** One repository of the change: its heading, then a card each for the local branch, tasks, commits and files. */
function RepoSection({ repo, all, changeId, specUrl, onChanged }: { repo: RepoLocalView; all: RepoLocalView[]; changeId: string; specUrl: string; onChanged: () => Promise<unknown> }) {
  const [switching, setSwitching] = useState(false);
  // Task being ticked off by hand (line in tasks.md) until the page shows the new state.
  const [ticking, setTicking] = useState<number | null>(null);
  const tick = async (t: TaskItem) => {
    setTicking(t.line);
    try {
      await api(`${specUrl}/implement/tasks`, { method: "POST", json: { repoKey: repo.key, line: t.line, text: t.text, done: !t.done } });
      await onChanged();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setTicking(null);
    }
  };
  const local = repo.local;

  const checkout = async () => {
    setSwitching(true);
    try {
      const r = await api<{ action: string }>(`${specUrl}/implement/checkout`, { method: "POST", json: { repoKey: repo.key } });
      toast.success(r.action === "already" ? "Already checked out" : `${repo.branch} checked out`);
    } catch (err) {
      toast.error((err as Error).message, { duration: 12_000 });
    } finally {
      setSwitching(false);
      void onChanged();
    }
  };

  return (
    <div className="space-y-3">
      {/* Repository heading */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-muted-foreground">
        <FolderGit2 className="size-4" />
        <span className="text-sm font-semibold text-foreground">{repo.fullName}</span>
        <span>{SCM_LABEL[repo.provider]}</span>
        {repo.branchUrl ? (
          <a href={repo.branchUrl} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 font-mono hover:text-foreground">
            <GitBranch className="size-3 shrink-0" /> <span className="truncate">{repo.branch}</span> <ExternalLink className="size-3 shrink-0" />
          </a>
        ) : (
          <code className="flex min-w-0 items-center gap-1">
            <GitBranch className="size-3 shrink-0" /> <span className="truncate">{repo.branch}</span>
          </code>
        )}
        <span className="flex-1" />
        {repo.mrUrl && (
          <a href={repo.mrUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:text-foreground">
            <GitPullRequest className="size-3" /> {repo.provider === "gitlab" ? "!" : "#"}
            {repo.mrNumber} <ExternalLink className="size-3" />
          </a>
        )}
      </div>

      {/*
        Wide screens: tasks (usually the longest part) on the left; local branch, commits and files in a column
        on the right that stays in view while the tasks scroll. Narrow screens: one column, setup → tasks → commits → files.
      */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] xl:items-start">
        <div className="contents xl:sticky xl:top-4 xl:col-start-2 xl:row-start-1 xl:block xl:max-h-[calc(100dvh-6rem)] xl:min-w-0 xl:space-y-5 xl:overflow-y-auto xl:pb-1">
          <Card className="order-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <FolderGit2 className="size-4 text-primary" />
              <span className="font-semibold">Local branch</span>
              {local ? (
                <>
                  <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 text-xs" title={local.worktree ? `Worktree of ${local.cloneDir}` : local.dir}>
                    {local.dir}
                  </code>
                  {local.checkedOut ? (
                    <Pill tone="green">
                      <CheckCircle2 className="size-3" /> {local.worktree ? "Checked out in a worktree" : "Checked out"}
                    </Pill>
                  ) : (
                    <Pill tone="amber">{local.currentBranch ? `On ${local.currentBranch}` : "Detached HEAD"}</Pill>
                  )}
                  {!local.checkedOut && !local.branchLocal && <Pill tone="muted">{local.branchFetched ? "not checked out yet" : "branch not on this machine yet"}</Pill>}
                  <span className="flex-1" />
                  {!local.checkedOut && (
                    <Button size="sm" onClick={checkout} disabled={switching} title={local.dirty ? "The clone has uncommitted changes to tracked files – commit or stash them first" : "Fetch the branch and switch to it"}>
                      {switching ? <Loader2 className="animate-spin" /> : <GitBranch />} Check out branch
                    </Button>
                  )}
                  {/* Always there; usable once the branch is checked out – otherwise Claude Code would work on another branch. */}
                  <span
                    title={
                      local.checkedOut
                        ? `Copy a command that starts Claude Code in this working tree${repo.applyCommand ? ` with OpenSpec's ${repo.applyCommand}` : " (OpenSpec's Claude commands are not installed in this repository – `openspec init --tools claude` adds /opsx:apply)"}:\n\n${claudeCommand(changeId, repo, all, local.dir)}`
                        : `Check out ${repo.branch} first – ${local.currentBranch ? `${local.currentBranch} is checked out` : "the clone is on a detached HEAD"}, so Claude Code would work on the wrong branch.`
                    }
                  >
                    <Button size="sm" variant="ghost" disabled={!local.checkedOut} onClick={() => void copy(claudeCommand(changeId, repo, all, local.dir), "Command")}>
                      <Copy /> Copy command
                    </Button>
                  </span>
                </>
              ) : (
                <>
                  <span className="flex basis-full items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    {repo.localProblem}
                  </span>
                  {/configured/.test(repo.localProblem ?? "") && (
                    <Button asChild size="sm" variant="outline">
                      <Link href="/settings">Open Settings</Link>
                    </Button>
                  )}
                </>
              )}
            </div>
            {local && (local.branchLocal || local.branchFetched) && (
              <BranchSync
                local={local}
                branch={repo.branch}
                baseBranch={repo.baseBranch}
                repoName={repo.fullName}
                pushUrl={`${specUrl}/implement/push`}
                conflictsUrl={`${specUrl}/implement/conflicts`}
                body={{ repoKey: repo.key }}
                onPushed={() => void onChanged()}
              />
            )}
          </Card>

          <Card className="order-3">
            <Commits repo={repo} />
          </Card>
          <Card className="order-3">
            <Files repo={repo} />
          </Card>
        </div>

        <Card className="order-2 xl:col-start-1 xl:row-start-1">
          <TaskList tasks={repo.tasks} branch={repo.branch} ticking={ticking} onTick={tick} />
        </Card>
      </div>
    </div>
  );
}

function Pill({ tone, children }: { tone: "green" | "amber" | "muted"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        tone === "green" && "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
        tone === "amber" && "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
        tone === "muted" && "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

interface TickProps {
  /** Line of the task being ticked off right now. */
  ticking: number | null;
  /** Ticks a task off by hand (only while the branch is checked out: tasks.md of the working tree is written). */
  onTick: ((t: TaskItem) => void) | null;
  branch: string;
}

function TaskList({ tasks, branch, ticking, onTick }: { tasks: TasksView | null } & TickProps) {
  const editable = tasks?.source === "working-tree";
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <ListChecks className="size-4 text-primary" /> Tasks
        {tasks && (
          <span className="text-xs font-normal text-muted-foreground">
            {tasks.complete}/{tasks.total}
            {tasks.source === "working-tree" ? " · live from your working tree" : tasks.source === "remote" ? " · from the pushed branch" : " · from the local branch"}
          </span>
        )}
      </div>
      {tasks && <YourTasks tasks={tasks} branch={branch} ticking={ticking} onTick={editable ? onTick : null} />}
      {!tasks || tasks.total === 0 ? (
        <p className="text-xs text-muted-foreground">No tasks found in tasks.md of this change.</p>
      ) : (
        <>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${(tasks.complete / tasks.total) * 100}%` }} />
          </div>
          <div className="space-y-2">
            {tasks.groups.map((g, i) => (
              <TaskGroup key={`${i}:${g.title}`} group={g} branch={branch} ticking={ticking} onTick={editable ? onTick : null} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function tickTitle(t: TaskItem, branch: string, editable: boolean) {
  if (!editable) return `Check out ${branch} to tick tasks off by hand`;
  if (t.done) return "Mark as not done (writes tasks.md in your working tree)";
  return t.owner === "human"
    ? "Your task – tick it off once it is done (writes tasks.md in your working tree)"
    : "Tick off by hand, e.g. after a visual check (writes tasks.md in your working tree)";
}

/** Marks a [human] task: the developer does it, Claude Code skips it. */
function OwnerBadge({ done }: { done?: boolean }) {
  return (
    <span
      className={cn(
        "mr-1.5 inline-flex translate-y-[-1px] items-center gap-0.5 rounded px-1 py-px align-middle text-[10px] font-medium no-underline",
        done ? "bg-muted text-muted-foreground" : "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300",
      )}
      title="[human] task – yours, Claude Code skips it"
    >
      <UserRound className="size-2.5" /> You
    </span>
  );
}

/** The open [human] tasks of the change, at the top of the task list – what the developer has to do. */
function YourTasks({ tasks, branch, ticking, onTick }: { tasks: TasksView } & TickProps) {
  const open = tasks.groups.flatMap((g) => g.tasks.filter((t) => t.owner === "human" && !t.done).map((t) => ({ t, group: g.title })));
  if (!open.length) return null;
  return (
    <div className="space-y-1.5 rounded-lg border border-violet-200 bg-violet-50/60 p-2.5 dark:border-violet-900 dark:bg-violet-950/30">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-800 dark:text-violet-300">
        <UserRound className="size-3.5" /> Your tasks ({open.length})
        <span className="font-normal text-violet-700/80 dark:text-violet-300/70">· Claude Code skips these</span>
      </div>
      <ul className="space-y-1">
        {open.map(({ t, group }) => (
          <li key={t.line} className="flex items-start gap-2 text-[13px] leading-snug">
            <button
              type="button"
              disabled={!onTick || ticking !== null}
              onClick={() => onTick?.(t)}
              title={tickTitle(t, branch, !!onTick)}
              className="group/tick mt-0.5 shrink-0 rounded-full enabled:cursor-pointer disabled:cursor-default"
            >
              {ticking === t.line ? (
                <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
              ) : (
                <Circle className="size-3.5 text-violet-400 group-enabled/tick:group-hover/tick:text-emerald-600" />
              )}
            </button>
            <span className="min-w-0">
              {t.label}
              {group && <span className="ml-1.5 text-[11px] text-muted-foreground">· {group}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

type TaskGroupView = TasksView["groups"][number];

/** A section of tasks.md: finished sections start collapsed, finished tasks show one line (click for the full text). */
function TaskGroup({ group: g, branch, ticking, onTick }: { group: TaskGroupView } & TickProps) {
  const done = g.tasks.filter((t) => t.done).length;
  const [open, setOpen] = useState(done < g.tasks.length);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const toggle = (i: number) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  return (
    <div className="space-y-1">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1">
          {g.title || "Tasks"} <span className="font-normal">({done}/{g.tasks.length})</span>
        </span>
        {done === g.tasks.length && <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />}
      </button>
      {open && (
        <ul className="space-y-0.5 pl-4.5">
          {g.tasks.map((t, i) => (
            <li key={i} className="flex items-start gap-2 text-[13px] leading-snug">
              <button
                type="button"
                disabled={!onTick || ticking !== null}
                onClick={() => onTick?.(t)}
                title={tickTitle(t, branch, !!onTick)}
                className="group/tick mt-0.5 shrink-0 rounded-full enabled:cursor-pointer disabled:cursor-default"
              >
                {ticking === t.line ? (
                  <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                ) : t.done ? (
                  <CheckCircle2 className="size-3.5 text-emerald-600" />
                ) : (
                  <Circle className="size-3.5 text-muted-foreground/60 group-enabled/tick:group-hover/tick:text-emerald-600" />
                )}
              </button>
              {t.done ? (
                <button
                  type="button"
                  onClick={() => toggle(i)}
                  title={expanded.has(i) ? undefined : t.label}
                  className={cn("min-w-0 text-left text-muted-foreground line-through decoration-muted-foreground/40", !expanded.has(i) && "line-clamp-1")}
                >
                  {t.owner === "human" && <OwnerBadge done />}
                  {t.label}
                </button>
              ) : (
                <span className="min-w-0">
                  {t.owner === "human" && <OwnerBadge />}
                  {t.label}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Commits({ repo }: { repo: RepoLocalView }) {
  const commits = repo.local?.commits ?? [];
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <GitCommitHorizontal className="size-4 text-primary" /> Commits
        <span className="text-xs font-normal text-muted-foreground">{commits.length}</span>
      </div>
      {!repo.local ? (
        <p className="text-xs text-muted-foreground">Commits are read from your local clone.</p>
      ) : !repo.local.branchLocal && !repo.local.branchFetched ? (
        <p className="text-xs text-muted-foreground">Check the branch out to see its commits.</p>
      ) : commits.length === 0 ? (
        <p className="text-xs text-muted-foreground">No commits on top of {repo.baseBranch} yet.</p>
      ) : (
        <ul className="max-h-72 space-y-1 overflow-y-auto">
          {commits.map((c) => (
            <li key={c.sha} className="flex items-baseline gap-2 text-[13px] leading-snug">
              <code className="shrink-0 font-mono text-[11px] text-muted-foreground">{c.sha.slice(0, 7)}</code>
              <span className="min-w-0 flex-1 truncate" title={c.subject}>
                {c.subject}
              </span>
              {c.unpushed && <span className="shrink-0 rounded bg-amber-100 px-1 text-[10px] text-amber-800 dark:bg-amber-950 dark:text-amber-300">local</span>}
              <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(c.date)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const FILE_DOT = { added: "bg-emerald-500", modified: "bg-amber-500", deleted: "bg-red-500", renamed: "bg-sky-500" } as const;

function Files({ repo }: { repo: RepoLocalView }) {
  const files = repo.local?.files ?? [];
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <FileDiff className="size-4 text-primary" /> Files changed
        <span className="text-xs font-normal text-muted-foreground">
          {files.length}
          {files.length > 0 && (
            <>
              {" · "}
              <span className="text-emerald-600">+{add}</span> <span className="text-red-600">−{del}</span>
            </>
          )}
        </span>
      </div>
      {files.length === 0 ? (
        <p className="text-xs text-muted-foreground">{repo.local ? "No changes compared with the base branch." : "Files are read from your local clone."}</p>
      ) : (
        <ul className="max-h-72 space-y-0.5 overflow-y-auto">
          {files.map((f) => (
            <li key={f.path} className="flex items-center gap-2 text-[12px]">
              <span className={cn("size-1.5 shrink-0 rounded-full", FILE_DOT[f.status])} title={f.status} />
              <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>
                {f.path}
              </span>
              {f.uncommitted && <span className="shrink-0 rounded bg-amber-100 px-1 text-[10px] text-amber-800 dark:bg-amber-950 dark:text-amber-300">uncommitted</span>}
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                <span className="text-emerald-600">+{f.additions}</span> <span className="text-red-600">−{f.deletions}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
