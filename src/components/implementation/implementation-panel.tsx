"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  ExternalLink,
  FileCode2,
  GitCommitHorizontal,
  GitPullRequest,
  Hammer,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  Play,
  Square,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Markdown } from "@/components/markdown";
import { ImplStatusBadge } from "@/components/status";
import { SpecRefinement } from "@/components/spec-refinement/spec-refinement";
import { fetcher } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import { SCM_LABEL } from "@/lib/scm/types";
import type { ChangeRepoView, CheckResultView, DiffFileView, SpecChangeView } from "@/lib/specs/types";

export type ImplAction = "implement" | "followup" | "push" | "mr" | "reset" | "cancel";

const FOLLOW_UP_EXAMPLES = [
  "Return 404 instead of 403 when the API key belongs to another tenant and add a test for it.",
  "Rename the endpoint to /api/v2/keys and update the client and the tests.",
  "Add input validation for the expiry date (max. 90 days) incl. tests.",
];

const prLabel = (repos: ChangeRepoView[]) => {
  const kinds = new Set(repos.map((r) => r.provider));
  return kinds.size === 1 ? (kinds.has("gitlab") ? "merge request" : "pull request") : "PR / MR";
};

export function ImplementationPanel({
  change,
  specUrl,
  action,
  busy,
  onImplement,
  onFollowUp,
  onPush,
  onCreateMr,
  onReset,
  onCancel,
}: {
  change: SpecChangeView;
  specUrl: string;
  action: string | null;
  busy: boolean;
  onImplement: () => void;
  onFollowUp: (instruction: string) => Promise<boolean>;
  onPush: () => void;
  onCreateMr: () => void;
  onReset: (repoKey?: string) => void;
  onCancel: () => void;
}) {
  const repos = change.repos.filter((r) => r.branch);
  const running = change.running && change.runningKind === "IMPLEMENT";
  const otherRun = change.running && !running;
  const status = running ? "RUNNING" : change.implStatus;
  const unpushed = repos.reduce((n, r) => n + r.impl.unpushed, 0);
  const hasWorkspace = repos.some((r) => r.impl.workspace);
  const hasPushed = repos.some((r) => r.impl.pushedAt || r.impl.commits.some((c) => c.pushed));
  const missingMr = repos.some((r) => !r.impl.mrUrl);
  const lastRun = change.runs.find((r) => r.kind === "IMPLEMENT");
  const label = prLabel(repos);
  const multi = repos.length > 1;

  return (
    <section className="space-y-4 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-center gap-3">
        {running ? <Loader2 className="size-5 animate-spin text-amber-600" /> : <Hammer className="size-5 text-violet-600" />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            Implementation {status && <ImplStatusBadge status={status} />}
          </div>
          <div className="text-xs text-muted-foreground">
            {running
              ? "Claude Code is implementing the change – setup, baseline checks, implementation, verification gate and review. Follow every step in the activity log."
              : `Claude Code implements the OpenSpec change on the feature branch${multi ? "es" : ""} in local workspace${multi ? "s" : ""}, runs the repository checks (build, lint, tests) and ${repos.length ? "pushes the commits when everything is green" : "…"}.`}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <Button size="sm" variant="outline" onClick={onCancel} disabled={action === "cancel"}>
              {action === "cancel" ? <Loader2 className="animate-spin" /> : <Square />} Cancel
            </Button>
          ) : (
            <>
              {hasWorkspace && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || otherRun}
                  title="Delete the local workspace(s). Unpushed work is lost; the remote branches stay untouched."
                  onClick={() => onReset()}
                >
                  {action === "reset" ? <Loader2 className="animate-spin" /> : <Trash2 />}
                </Button>
              )}
              {unpushed > 0 && (
                <Button size="sm" variant="outline" onClick={onPush} disabled={busy || otherRun} title="Push the local commits to the feature branch (fast-forward only)">
                  {action === "push" ? <Loader2 className="animate-spin" /> : <Upload />} Push {unpushed} commit{unpushed === 1 ? "" : "s"}
                </Button>
              )}
              {hasPushed && missingMr && (
                <Button size="sm" variant="outline" onClick={onCreateMr} disabled={busy || otherRun}>
                  {action === "mr" ? <Loader2 className="animate-spin" /> : <GitPullRequest />} Create draft {label}
                  {multi ? "s" : ""}
                </Button>
              )}
              <Button size="sm" onClick={onImplement} disabled={busy || otherRun || !repos.length}>
                {action === "implement" ? <Loader2 className="animate-spin" /> : <Play />} {change.implStatus ? "Continue" : "Implement"}
              </Button>
            </>
          )}
        </div>
      </div>

      {!running && change.implError && (
        <Alert variant={change.implStatus === "FAILED" ? "destructive" : "default"}>
          <AlertTriangle />
          <AlertTitle>{change.implStatus === "FAILED" ? "Implementation failed" : change.implStatus === "CANCELLED" ? "Cancelled" : "Needs attention"}</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap">{change.implError}</AlertDescription>
        </Alert>
      )}

      <div className="space-y-3">
        {repos.map((r) => (
          <RepoImplCard key={r.key} repo={r} specUrl={specUrl} multi={multi} busy={busy || change.running} onReset={() => onReset(r.key)} />
        ))}
      </div>

      {lastRun?.summary && !running && (
        <details className="group rounded-md border bg-muted/20 px-3 py-2 text-sm" open>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground select-none">
            Agent summary · {new Date(lastRun.startedAt).toLocaleString()}
            {lastRun.costUsd != null ? ` · $${lastRun.costUsd.toFixed(2)}` : ""}
          </summary>
          <div className="mt-2">
            {lastRun.instruction && <p className="mb-2 text-xs text-muted-foreground italic">“{lastRun.instruction}”</p>}
            <Markdown>{lastRun.summary}</Markdown>
          </div>
        </details>
      )}

      {change.implStatus && !change.running && (
        <div className="space-y-2 border-t pt-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <MessageSquarePlus className="size-4 text-primary" /> Follow-up change
          </h3>
          <SpecRefinement
            busy={action === "followup"}
            disabled={busy}
            onSubmit={onFollowUp}
            examples={FOLLOW_UP_EXAMPLES}
            submitLabel="Apply change"
            icon={Hammer}
            hint="Claude Code continues in the same workspace, commits, runs the checks again and pushes when they pass."
          />
        </div>
      )}
    </section>
  );
}

function RepoImplCard({ repo, specUrl, multi, busy, onReset }: { repo: ChangeRepoView; specUrl: string; multi: boolean; busy: boolean; onReset: () => void }) {
  const impl = repo.impl;
  const baselineFailed = new Set((impl.baseline ?? []).filter((c) => !c.ok).map((c) => c.name));
  const checksOk = impl.checks?.every((c) => c.ok || baselineFailed.has(c.name));
  return (
    <div className="rounded-lg border">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/30 px-3 py-2 text-xs">
        <span className="font-semibold">{repo.fullName}</span>
        <span className="text-muted-foreground">{SCM_LABEL[repo.provider]}</span>
        {repo.branchUrl ? (
          <a href={repo.branchUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-mono text-muted-foreground hover:text-foreground">
            {repo.branch} <ExternalLink className="size-3" />
          </a>
        ) : (
          <code className="text-muted-foreground">{repo.branch}</code>
        )}
        <span className="flex-1" />
        {impl.workspace ? (
          <span className={cn("text-muted-foreground", (impl.unpushed > 0 || impl.dirty) && "text-amber-700 dark:text-amber-400")}>
            {impl.dirty ? "uncommitted changes · " : ""}
            {impl.unpushed ? `${impl.unpushed} unpushed commit${impl.unpushed === 1 ? "" : "s"}` : impl.pushedAt ? `pushed ${new Date(impl.pushedAt).toLocaleString()}` : "workspace ready"}
          </span>
        ) : (
          <span className="text-muted-foreground">{impl.pushedAt ? `pushed ${new Date(impl.pushedAt).toLocaleString()} · no local workspace` : "not started"}</span>
        )}
        {impl.mrUrl && (
          <a href={impl.mrUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-medium text-primary hover:underline">
            <GitPullRequest className="size-3" /> {repo.provider === "gitlab" ? "!" : "#"}
            {impl.mrNumber}
          </a>
        )}
        {multi && impl.workspace && (
          <Button size="icon-xs" variant="ghost" disabled={busy} onClick={onReset} title="Reset this workspace (unpushed work is lost)">
            <Trash2 />
          </Button>
        )}
      </div>

      <div className="grid gap-4 p-3 lg:grid-cols-2">
        {/* Tasks + checks */}
        <div className="space-y-3">
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-xs font-medium">
              <ListChecks className="size-3.5 text-muted-foreground" /> Tasks
              {impl.tasks && (
                <span className="text-muted-foreground">
                  {impl.tasks.complete}/{impl.tasks.total}
                </span>
              )}
            </div>
            {impl.tasks ? (
              <>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn("h-full rounded-full", impl.tasks.complete === impl.tasks.total ? "bg-emerald-500" : "bg-violet-500")}
                    style={{ width: `${impl.tasks.total ? Math.round((impl.tasks.complete / impl.tasks.total) * 100) : 0}%` }}
                  />
                </div>
                {impl.tasks.pending.length > 0 && (
                  <details className="mt-1 text-xs">
                    <summary className="cursor-pointer text-muted-foreground select-none">{impl.tasks.pending.length} open</summary>
                    <ul className="mt-1 space-y-0.5 pl-1">
                      {impl.tasks.pending.map((t, i) => (
                        <li key={i} className="flex gap-1.5">
                          <CircleDashed className="mt-0.5 size-3 shrink-0 text-muted-foreground" /> {t}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Not started.</p>
            )}
          </div>

          <div>
            <div className="mb-1 flex items-center gap-1.5 text-xs font-medium">
              {impl.checks ? (
                checksOk ? (
                  <CheckCircle2 className="size-3.5 text-emerald-600" />
                ) : (
                  <XCircle className="size-3.5 text-red-600" />
                )
              ) : (
                <CircleDashed className="size-3.5 text-muted-foreground" />
              )}
              Checks
            </div>
            {impl.checks ? (
              <ul className="space-y-1">
                {impl.checks.map((c) => (
                  <CheckRow key={c.name} check={c} preExisting={!c.ok && baselineFailed.has(c.name)} />
                ))}
                {!impl.checks.length && <li className="text-xs text-muted-foreground">No checks configured or detected.</li>}
              </ul>
            ) : impl.commands.length || impl.setup ? (
              <ul className="space-y-0.5 text-xs text-muted-foreground">
                {impl.setup && (
                  <li>
                    setup: <code>{impl.setup.command}</code>
                  </li>
                )}
                {impl.commands.map((c) => (
                  <li key={c.name}>
                    {c.name}: <code>{c.command}</code>
                    {c.source === "detected" ? " (detected)" : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                Run after the implementation (configured in the project&apos;s repository settings or detected from package.json, pom.xml, go.mod, …).
              </p>
            )}
            {impl.subprojects.length > 0 && (
              <details className="mt-1 text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  {impl.subprojects.length} sub-project{impl.subprojects.length === 1 ? "" : "s"} detected – their checks run when the change touches them
                </summary>
                <ul className="mt-1 max-h-40 space-y-0.5 overflow-auto pl-3">
                  {impl.subprojects.map((s) => (
                    <li key={s}>
                      <code>{s}</code>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>

        {/* Commits + files */}
        <div className="space-y-3">
          {impl.commits.length > 0 && (
            <div>
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium">
                <GitCommitHorizontal className="size-3.5 text-muted-foreground" /> Commits
              </div>
              <ul className="max-h-40 space-y-0.5 overflow-y-auto text-xs">
                {impl.commits.map((c) => (
                  <li key={c.sha} className="flex items-center gap-2">
                    <code className="text-muted-foreground">{c.sha.slice(0, 7)}</code>
                    <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                    {!c.pushed && <span className="shrink-0 rounded bg-amber-100 px-1 text-[10px] text-amber-800 dark:bg-amber-950 dark:text-amber-300">local</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {impl.diff && impl.diff.length > 0 && <ChangedFiles files={impl.diff} specUrl={specUrl} repoKey={repo.key} canDiff={impl.workspace} />}
        </div>
      </div>
    </div>
  );
}

function CheckRow({ check, preExisting }: { check: CheckResultView; preExisting: boolean }) {
  const head = (
    <span className="flex min-w-0 items-center gap-1.5">
      {check.ok ? (
        <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />
      ) : preExisting ? (
        <AlertTriangle className="size-3.5 shrink-0 text-amber-600" />
      ) : (
        <XCircle className="size-3.5 shrink-0 text-red-600" />
      )}
      <span className="font-medium">{check.name}</span>
      <code className="min-w-0 truncate text-muted-foreground">{check.command}</code>
      <span className="shrink-0 text-muted-foreground">
        {check.timedOut ? "timeout" : check.ok ? "" : `exit ${check.exitCode}`} {Math.round(check.durationMs / 1000)}s
      </span>
      {preExisting && <span className="shrink-0 rounded bg-amber-100 px-1 text-[10px] text-amber-800 dark:bg-amber-950 dark:text-amber-300">failed before</span>}
    </span>
  );
  if (check.ok || !check.outputTail) return <li className="text-xs">{head}</li>;
  return (
    <li className="text-xs">
      <details>
        <summary className="cursor-pointer list-none select-none">{head}</summary>
        <pre className="mt-1 max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap">{check.outputTail.slice(-8000)}</pre>
      </details>
    </li>
  );
}

const FILE_ACTION: Record<DiffFileView["action"], string> = {
  added: "text-emerald-700 dark:text-emerald-400",
  modified: "text-amber-700 dark:text-amber-400",
  deleted: "text-red-600 line-through",
};

function ChangedFiles({ files, specUrl, repoKey, canDiff }: { files: DiffFileView[]; specUrl: string; repoKey: string; canDiff: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium">
        <FileCode2 className="size-3.5 text-muted-foreground" /> {files.length} file{files.length === 1 ? "" : "s"} changed
        <span className="text-emerald-700 dark:text-emerald-400">+{add}</span>
        <span className="text-red-600">−{del}</span>
      </div>
      <ul className="max-h-72 space-y-0.5 overflow-y-auto text-xs">
        {files.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              disabled={!canDiff || f.binary}
              onClick={() => setOpen(open === f.path ? null : f.path)}
              className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-muted disabled:cursor-default disabled:hover:bg-transparent"
              title={canDiff ? "Show diff" : "Diff only available while the local workspace exists"}
            >
              <ChevronRight className={cn("size-3 shrink-0 text-muted-foreground transition-transform", open === f.path && "rotate-90", (!canDiff || f.binary) && "opacity-0")} />
              <span className={cn("min-w-0 flex-1 truncate font-mono", FILE_ACTION[f.action])}>{f.path}</span>
              {f.binary ? (
                <span className="text-muted-foreground">binary</span>
              ) : (
                <>
                  <span className="text-emerald-700 dark:text-emerald-400">+{f.additions}</span>
                  <span className="text-red-600">−{f.deletions}</span>
                </>
              )}
            </button>
            {open === f.path && <FileDiff specUrl={specUrl} repoKey={repoKey} path={f.path} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FileDiff({ specUrl, repoKey, path }: { specUrl: string; repoKey: string; path: string }) {
  const q = useSWR<{ diff: string }>(`${specUrl}/implement/diff?repo=${encodeURIComponent(repoKey)}&path=${encodeURIComponent(path)}`, fetcher, {
    revalidateOnFocus: false,
  });
  if (q.error) return <p className="px-2 py-1 text-red-600">{(q.error as Error).message}</p>;
  if (!q.data)
    return (
      <p className="flex items-center gap-1 px-2 py-1 text-muted-foreground">
        <Loader2 className="size-3 animate-spin" /> Loading diff…
      </p>
    );
  const lines = q.data.diff.split("\n");
  const body = lines.slice(Math.max(0, lines.findIndex((l) => l.startsWith("@@"))));
  return (
    <pre className="my-1 max-h-96 overflow-auto rounded border bg-background font-mono text-[11px] leading-relaxed">
      {body.map((l, i) => (
        <div
          key={i}
          className={cn(
            "px-2 whitespace-pre",
            l.startsWith("+") && "bg-emerald-100/70 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
            l.startsWith("-") && "bg-red-100/70 text-red-900 dark:bg-red-950 dark:text-red-200",
            l.startsWith("@@") && "bg-muted text-muted-foreground",
          )}
        >
          {l || " "}
        </div>
      ))}
    </pre>
  );
}
