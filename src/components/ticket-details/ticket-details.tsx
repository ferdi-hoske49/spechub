"use client";

import { useCallback, useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileCode2,
  GitBranch,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  XCircle,
  Download,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Markdown } from "@/components/markdown";
import { JiraStatusPill, SpecStatusBadge } from "@/components/status";
import { SpecViewer } from "@/components/spec-viewer/spec-viewer";
import { SpecRefinement } from "@/components/spec-refinement/spec-refinement";
import { AgentActivity } from "@/components/agent-activity/agent-activity";
import { api, fetcher } from "@/lib/client/api";
import { useRunEvents } from "@/hooks/use-run-events";
import { cn } from "@/lib/utils";
import type { TicketDetail } from "@/lib/jira/types";
import type { SpecChangeView, ValidationView } from "@/lib/specs/types";
import type { ProjectView } from "@/lib/projects";
import { SCM_LABEL, type ExistingDetection, type ScmKind } from "@/lib/scm/types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// Repo picker values are provider-qualified: "github:owner/repo" / "gitlab:group/sub/project".
const repoValue = (r: { provider: ScmKind; fullName: string }) => `${r.provider}:${r.fullName}`;
const parseRepoValue = (v: string) => {
  const i = v.indexOf(":");
  return { provider: v.slice(0, i) as ScmKind, repository: v.slice(i + 1) };
};

type Action = "generate" | "refine" | "undo" | "validate" | "publish" | "cancel" | "discard" | "import" | null;

export function TicketDetails({ project, issueKey, onChangesUpdated }: { project: ProjectView; issueKey: string; onChangesUpdated: () => void }) {
  const ticketUrl = `/api/jira/issues/${encodeURIComponent(issueKey)}`;
  const specUrl = `/api/projects/${encodeURIComponent(project.id)}/tickets/${encodeURIComponent(issueKey)}/spec`;

  const ticketQ = useSWR<TicketDetail>(ticketUrl, fetcher, { revalidateOnFocus: false });
  const specQ = useSWR<{ change: SpecChangeView | null }>(specUrl, fetcher, {
    revalidateOnFocus: false,
    refreshInterval: (d) => (d?.change?.status === "GENERATING" ? 5000 : 0),
  });
  const change = specQ.data?.change ?? null;
  const status = change?.status ?? "NONE";
  const showDetection = specQ.data !== undefined && (!change || change.status === "ERROR");
  const existingQ = useSWR<ExistingDetection>(showDetection ? `${specUrl}/existing` : null, fetcher, { revalidateOnFocus: false });

  const [action, setAction] = useState<Action>(null);
  // Target repository for (re-)generation; defaults to the failed change's repository or the project's first one.
  const [repoChoice, setRepoChoice] = useState<string | null>(null);
  const targetRepo =
    repoChoice ??
    (change ? repoValue({ provider: change.repoProvider, fullName: change.repository }) : project.repositories[0] ? repoValue(project.repositories[0]) : "");
  const [tab, setTab] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    await specQ.mutate();
    onChangesUpdated();
  }, [specQ, onChangesUpdated]);

  const { events } = useRunEvents(specUrl, !!change, () => {
    void refreshAll();
  });

  const run = async (a: Exclude<Action, null>, fn: () => Promise<unknown>, success?: string) => {
    setAction(a);
    try {
      await fn();
      if (success) toast.success(success);
      await refreshAll();
      return true;
    } catch (err) {
      toast.error((err as Error).message, { duration: 10_000 });
      await refreshAll();
      return false;
    } finally {
      setAction(null);
    }
  };

  const generate = () =>
    run("generate", () => api(`${specUrl}/generate`, { method: "POST", json: targetRepo ? parseRepoValue(targetRepo) : {} })).then((ok) => ok && setTab("activity"));
  const refine = (instruction: string) => run("refine", () => api(`${specUrl}/refine`, { method: "POST", json: { instruction } }));
  const undo = () => run("undo", () => api(`${specUrl}/undo`, { method: "POST" }), "Last agent change undone");
  const validate = () =>
    run("validate", async () => {
      const r = await api<{ validation: ValidationView }>(`${specUrl}/validate`, { method: "POST" });
      if (r.validation.valid) toast.success("OpenSpec validation passed");
      else toast.error("OpenSpec validation failed – see issues");
    });
  const publish = () =>
    run("publish", async () => {
      const r = await api<{ branch: string; branchUrl: string }>(`${specUrl}/publish`, { method: "POST" });
      toast.success(`Branch ${r.branch} created`, {
        action: { label: "Open", onClick: () => window.open(r.branchUrl, "_blank", "noopener") },
      });
    });
  const cancel = () => run("cancel", () => api(`${specUrl}/cancel`, { method: "POST" }), "Cancellation requested");
  const discard = () => {
    const msg =
      change?.status === "PUBLISHED"
        ? `Remove the local SpecHub record? The ${SCM_LABEL[change.repoProvider]} branch is NOT deleted.`
        : "Discard the spec draft for this ticket? This cannot be undone.";
    if (!window.confirm(msg)) return;
    void run("discard", () => api(specUrl, { method: "DELETE" }), "Draft discarded");
  };
  const importSpecs = (provider: ScmKind, repository: string, ref: string, path: string) =>
    run("import", () => api(`${specUrl}/import`, { method: "POST", json: { provider, repository, ref, path } }), "Existing specs imported");
  const repoPicker =
    project.repositories.length > 1 ? (
      <RepoPicker repositories={project.repositories} value={targetRepo} onChange={setRepoChoice} disabled={action !== null} />
    ) : null;

  const ticket = ticketQ.data;
  const hasArtifacts = !!change?.artifacts.length;
  const activeTab = tab ?? (status === "GENERATING" ? "activity" : hasArtifacts ? "specs" : "ticket");
  const busy = action !== null;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-5 p-6">
        {/* Header */}
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {ticket?.url ? (
                <a href={ticket.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-mono font-medium text-muted-foreground hover:text-foreground">
                  {issueKey} <ExternalLink className="size-3" />
                </a>
              ) : (
                <span className="font-mono font-medium text-muted-foreground">{issueKey}</span>
              )}
              {ticket && (
                <>
                  <span className="text-muted-foreground">·</span>
                  <span className="text-muted-foreground">{ticket.issueType}</span>
                  <JiraStatusPill status={ticket.status} category={ticket.statusCategory} />
                  {ticket.priority && <span className="text-xs text-muted-foreground">Priority: {ticket.priority}</span>}
                  {ticket.sprint && <span className="text-xs text-muted-foreground">· {ticket.sprint}</span>}
                </>
              )}
              {specQ.data && <SpecStatusBadge status={status} />}
            </div>
            {ticket ? (
              <h1 className="text-xl font-semibold tracking-tight">{ticket.summary}</h1>
            ) : ticketQ.error ? (
              <p className="text-sm text-red-600">{ticketQ.error.message}</p>
            ) : (
              <Skeleton className="h-7 w-2/3" />
            )}
            {ticket && (
              <p className="text-xs text-muted-foreground">
                Assignee: {ticket.assignee ?? "Unassigned"} · Reporter: {ticket.reporter ?? "–"}
                {ticket.updated ? ` · Updated ${new Date(ticket.updated).toLocaleString()}` : ""}
              </p>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={() => void Promise.all([ticketQ.mutate(), specQ.mutate(), existingQ.mutate()])} title="Reload ticket from Jira">
            <RefreshCw className={cn(ticketQ.isValidating && "animate-spin")} /> Refresh
          </Button>
        </div>

        {/* Status / action panel */}
        <section className="rounded-xl border bg-card p-4 shadow-xs">
          {specQ.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : status === "NONE" ? (
            <NoSpecsPanel
              busy={busy}
              action={action}
              onGenerate={generate}
              repoPicker={repoPicker}
              noRepository={!project.repositories.length}
              projectId={project.id}
              detection={existingQ.data}
              detectionLoading={existingQ.isLoading}
              detectionError={existingQ.error}
              onImport={importSpecs}
            />
          ) : status === "GENERATING" ? (
            <div className="flex flex-wrap items-center gap-3">
              <Loader2 className="size-5 animate-spin text-amber-600" />
              <div className="flex-1">
                <div className="font-medium">{change?.runs[0]?.kind === "REFINE" ? "Agent is updating the specs…" : "Agent is generating the specs…"}</div>
                <div className="text-xs text-muted-foreground">
                  Analysing ticket and repository {change?.repository}@{change?.baseBranch}. You can follow every step in the activity log.
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={cancel} disabled={busy}>
                <Square /> Cancel
              </Button>
            </div>
          ) : status === "ERROR" ? (
            <div className="space-y-3">
              <Alert variant="destructive">
                <AlertTriangle />
                <AlertTitle>Spec generation failed</AlertTitle>
                <AlertDescription className="whitespace-pre-wrap">{change?.error ?? "Unknown error"}</AlertDescription>
              </Alert>
              <div className="flex flex-wrap items-center gap-2">
                {repoPicker}
                <Button size="sm" onClick={generate} disabled={busy}>
                  {action === "generate" ? <Loader2 className="animate-spin" /> : <RotateCcw />} Retry
                </Button>
                <Button size="sm" variant="ghost" onClick={discard} disabled={busy}>
                  <Trash2 /> Discard
                </Button>
              </div>
              {existingQ.data && (existingQ.data.specs.length > 0 || existingQ.data.branches.length > 0) && (
                <ExistingList detection={existingQ.data} onImport={importSpecs} busy={busy} multiRepo={project.repositories.length > 1} />
              )}
            </div>
          ) : status === "PUBLISHED" && change ? (
            <PublishedPanel change={change} onDiscard={discard} busy={busy} />
          ) : change ? (
            <DraftPanel change={change} action={action} busy={busy} onValidate={validate} onUndo={undo} onPublish={publish} onDiscard={discard} />
          ) : null}
        </section>

        {status === "DRAFT" && change && (
          <section className="space-y-2 rounded-xl border bg-card p-4 shadow-xs">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Sparkles className="size-4 text-primary" /> Refine specs
            </h2>
            <SpecRefinement busy={action === "refine"} disabled={busy} onSubmit={refine} />
          </section>
        )}

        <Tabs value={activeTab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="specs" disabled={!hasArtifacts}>
              Specs {hasArtifacts ? `(${change!.artifacts.length})` : ""}
            </TabsTrigger>
            <TabsTrigger value="ticket">Ticket</TabsTrigger>
            <TabsTrigger value="activity" disabled={!change}>
              Agent activity
            </TabsTrigger>
          </TabsList>

          <TabsContent value="specs" className="mt-3">
            {change && hasArtifacts && <SpecViewer changeId={change.changeId} artifacts={change.artifacts} lastRunChanges={change.lastRunChanges} />}
          </TabsContent>

          <TabsContent value="ticket" className="mt-3">
            {ticket ? <TicketContent ticket={ticket} /> : <Skeleton className="h-64 w-full" />}
          </TabsContent>

          <TabsContent value="activity" className="mt-3 space-y-4">
            {change && (
              <>
                <AgentActivity events={events} active={status === "GENERATING"} />
                <RunHistory change={change} />
              </>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function RepoPicker({
  repositories,
  value,
  onChange,
  disabled,
}: {
  repositories: ProjectView["repositories"];
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger size="sm" className="max-w-[28rem]" title="Target repository – specs and the feature branch are created here; all project repositories are read as context">
        <GitBranch className="size-3.5 text-muted-foreground" />
        <SelectValue placeholder="Target repository" />
      </SelectTrigger>
      <SelectContent>
        {repositories.map((r, i) => (
          <SelectItem key={repoValue(r)} value={repoValue(r)}>
            {r.fullName}
            <span className="text-muted-foreground">
              @{r.baseBranch} · {SCM_LABEL[r.provider]}
              {i === 0 ? " · default" : ""}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function NoSpecsPanel({
  busy,
  action,
  onGenerate,
  repoPicker,
  noRepository,
  projectId,
  detection,
  detectionLoading,
  detectionError,
  onImport,
}: {
  busy: boolean;
  action: Action;
  onGenerate: () => void;
  repoPicker: React.ReactNode;
  noRepository: boolean;
  projectId: string;
  detection?: ExistingDetection;
  detectionLoading: boolean;
  detectionError?: Error;
  onImport: (provider: ScmKind, repository: string, ref: string, path: string) => void;
}) {
  if (noRepository) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <FileCode2 className="size-5 text-muted-foreground" />
        <div className="flex-1 text-sm text-muted-foreground">This project has no repository yet. Add one to generate specs.</div>
        <Button asChild size="sm" variant="outline">
          <a href={`/projects?id=${encodeURIComponent(projectId)}`}>Edit project</a>
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <FileCode2 className="size-5 text-muted-foreground" />
        <div className="flex-1">
          <div className="font-medium">No specs yet</div>
          <div className="text-xs text-muted-foreground">
            The agent reads the ticket and explores the project repositories, then writes proposal, spec deltas, design and tasks as an OpenSpec change and validates them with the OpenSpec CLI.
          </div>
        </div>
        {repoPicker}
        <Button onClick={onGenerate} disabled={busy}>
          {action === "generate" ? <Loader2 className="animate-spin" /> : <Sparkles />} Create Specs
        </Button>
      </div>
      {detectionLoading && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" /> Checking the project repositories for existing specs and branches of this ticket…
        </div>
      )}
      {detectionError && <div className="text-xs text-muted-foreground">Could not check the repositories: {detectionError.message}</div>}
      {detection?.errors?.map((e) => (
        <div key={e} className="text-xs text-muted-foreground">
          Could not check {e}
        </div>
      ))}
      {detection && (detection.specs.length > 0 || detection.branches.length > 0) && (
        <ExistingList detection={detection} onImport={onImport} busy={busy} multiRepo={!!repoPicker} />
      )}
    </div>
  );
}

function ExistingList({
  detection,
  onImport,
  busy,
  multiRepo,
}: {
  detection: ExistingDetection;
  onImport: (provider: ScmKind, repository: string, ref: string, path: string) => void;
  busy: boolean;
  multiRepo: boolean;
}) {
  return (
    <Alert>
      <AlertTriangle />
      <AlertTitle>Existing specs / branches found for this ticket</AlertTitle>
      <AlertDescription>
        <ul className="mt-1 w-full space-y-1.5">
          {detection.specs.map((s) => (
            <li key={`${s.repository}:${s.ref}:${s.path}`} className="flex flex-wrap items-center gap-2 text-xs">
              {multiRepo && (
                <span className="font-medium">
                  {s.repository} <span className="font-normal text-muted-foreground">({SCM_LABEL[s.provider]})</span>
                </span>
              )}
              <code className="rounded bg-muted px-1">{s.path}</code>
              <span className="text-muted-foreground">
                on <code>{s.ref}</code>
                {s.archived ? " (archived)" : ""}
              </span>
              <span className="flex-1" />
              <Button asChild size="xs" variant="ghost">
                <a href={s.url} target="_blank" rel="noreferrer">
                  <ExternalLink /> Open
                </a>
              </Button>
              <Button size="xs" variant="outline" disabled={busy} onClick={() => onImport(s.provider, s.repository, s.ref, s.path)}>
                <Download /> Import
              </Button>
            </li>
          ))}
          {detection.branches
            .filter((b) => !detection.specs.some((s) => s.repository === b.repository && s.ref === b.name))
            .map((b) => (
              <li key={`${b.repository}:${b.name}`} className="flex items-center gap-2 text-xs">
                <GitBranch className="size-3" />
                {multiRepo && <span className="font-medium">{b.repository}</span>}
                <code>{b.name}</code>
                <span className="text-muted-foreground">(no OpenSpec change on this branch)</span>
                <span className="flex-1" />
                <Button asChild size="xs" variant="ghost">
                  <a href={b.url} target="_blank" rel="noreferrer">
                    <ExternalLink /> Open
                  </a>
                </Button>
              </li>
            ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function ValidationBadge({ validation }: { validation: ValidationView | null }) {
  if (!validation) return <span className="text-xs text-muted-foreground">Not validated</span>;
  const errors = validation.issues.filter((i) => i.level === "ERROR").length;
  const warnings = validation.issues.filter((i) => i.level === "WARNING").length;
  return validation.valid ? (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
      <CheckCircle2 className="size-3.5" /> Valid{warnings ? ` · ${warnings} warning${warnings > 1 ? "s" : ""}` : ""}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-red-600">
      <XCircle className="size-3.5" /> {errors} error{errors === 1 ? "" : "s"}
      {warnings ? ` · ${warnings} warnings` : ""}
    </span>
  );
}

function DraftPanel({
  change,
  action,
  busy,
  onValidate,
  onUndo,
  onPublish,
  onDiscard,
}: {
  change: SpecChangeView;
  action: Action;
  busy: boolean;
  onValidate: () => void;
  onUndo: () => void;
  onPublish: () => void;
  onDiscard: () => void;
}) {
  const lastRun = change.runs.find((r) => r.status !== "UNDONE");
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium">Draft</span>
            <ValidationBadge validation={change.validation} />
          </div>
          <div className="truncate text-xs text-muted-foreground">
            <code>openspec/changes/{change.changeId}/</code> → branch <code>{change.plannedBranch}</code> in <code>{change.repository}</code> from{" "}
            <code>{change.baseBranch}</code>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onDiscard} disabled={busy} title="Discard draft">
            <Trash2 />
          </Button>
          <Button size="sm" variant="outline" onClick={onValidate} disabled={busy}>
            {action === "validate" ? <Loader2 className="animate-spin" /> : <ShieldCheck />} Validate
          </Button>
          <Button size="sm" variant="outline" onClick={onUndo} disabled={busy || !change.canUndo} title="Revert the last agent run">
            {action === "undo" ? <Loader2 className="animate-spin" /> : <Undo2 />} Undo last change
          </Button>
          <Button size="sm" onClick={onPublish} disabled={busy || change.valid === false}>
            {action === "publish" ? <Loader2 className="animate-spin" /> : <GitBranch />} Create Branch
          </Button>
        </div>
      </div>

      {change.error && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription className="whitespace-pre-wrap">{change.error}</AlertDescription>
        </Alert>
      )}

      {change.validation && change.validation.issues.length > 0 && (
        <ul className="space-y-1 rounded-md border bg-muted/30 p-2 text-xs">
          {change.validation.issues.map((i, idx) => (
            <li key={idx} className="flex gap-2">
              <span className={cn("shrink-0 font-semibold", i.level === "ERROR" ? "text-red-600" : "text-amber-600")}>{i.level}</span>
              <span className="text-muted-foreground">{i.path}</span>
              <span>{i.message}</span>
            </li>
          ))}
        </ul>
      )}

      {lastRun?.summary && (
        <details className="group rounded-md border bg-muted/20 px-3 py-2 text-sm">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground select-none">
            Agent result · {lastRun.kind === "GENERATE" ? "initial generation" : "refinement"} · {new Date(lastRun.startedAt).toLocaleString()}
            {lastRun.changes.length > 0 && ` · ${lastRun.changes.map((c) => `${c.path} (${c.action})`).join(", ")}`}
          </summary>
          <div className="mt-2">
            {lastRun.instruction && <p className="mb-2 text-xs text-muted-foreground italic">“{lastRun.instruction}”</p>}
            <Markdown>{lastRun.summary}</Markdown>
          </div>
        </details>
      )}
    </div>
  );
}

function PublishedPanel({ change, onDiscard, busy }: { change: SpecChangeView; onDiscard: () => void; busy: boolean }) {
  const handover = `git fetch origin && git switch ${change.branch}\n# then ask your coding agent:\n# "Implement the OpenSpec change openspec/changes/${change.changeId} – work through tasks.md and tick off each task."`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <GitBranch className="size-5 text-emerald-600" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">
            Published to <code className="rounded bg-muted px-1">{change.branch}</code>
          </div>
          <div className="text-xs text-muted-foreground">
            {SCM_LABEL[change.repoProvider]} · {change.repository}
            {change.publishedCommitSha ? ` · commit ${change.publishedCommitSha.slice(0, 7)}` : ""}
            {change.publishedAt ? ` · ${new Date(change.publishedAt).toLocaleString()}` : ""}
          </div>
        </div>
        <Button size="sm" variant="ghost" onClick={onDiscard} disabled={busy} title="Remove local record">
          <Trash2 />
        </Button>
        {change.branchUrl && (
          <Button asChild size="sm">
            <a href={change.branchUrl} target="_blank" rel="noreferrer">
              <ExternalLink /> Open {SCM_LABEL[change.repoProvider]} Branch
            </a>
          </Button>
        )}
      </div>
      <div className="relative rounded-md border bg-muted/40 p-3">
        <div className="mb-1 text-[11px] font-medium text-muted-foreground uppercase">Handover</div>
        <pre className="font-mono text-[12px] whitespace-pre-wrap">{handover}</pre>
        <Button
          size="icon-xs"
          variant="ghost"
          className="absolute top-2 right-2"
          onClick={() => {
            void navigator.clipboard.writeText(handover);
            toast.success("Copied");
          }}
        >
          <Copy />
        </Button>
      </div>
    </div>
  );
}

function TicketContent({ ticket }: { ticket: TicketDetail }) {
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_260px]">
      <div className="space-y-5">
        <section className="rounded-xl border bg-card p-5">
          <h2 className="mb-2 text-sm font-semibold">Description</h2>
          {ticket.description ? <Markdown>{ticket.description}</Markdown> : <p className="text-sm text-muted-foreground">No description.</p>}
        </section>
        <section className="rounded-xl border bg-card p-5">
          <h2 className="mb-2 text-sm font-semibold">
            Acceptance Criteria{" "}
            {ticket.acceptanceCriteriaField && <span className="font-normal text-muted-foreground">({ticket.acceptanceCriteriaField})</span>}
          </h2>
          {ticket.acceptanceCriteria ? (
            <Markdown>{ticket.acceptanceCriteria}</Markdown>
          ) : (
            <p className="text-sm text-muted-foreground">No dedicated acceptance criteria field found – the agent will derive them from the description.</p>
          )}
        </section>
        {ticket.comments.length > 0 && (
          <section className="rounded-xl border bg-card p-5">
            <h2 className="mb-3 text-sm font-semibold">Comments ({ticket.comments.length})</h2>
            <ul className="space-y-4">
              {ticket.comments.map((c, i) => (
                <li key={i} className="border-l-2 pl-3">
                  <div className="mb-1 text-xs text-muted-foreground">
                    {c.author} · {new Date(c.created).toLocaleString()}
                  </div>
                  <Markdown>{c.body}</Markdown>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <aside className="space-y-4 text-sm">
        <Meta label="Labels" value={ticket.labels.join(", ")} />
        <Meta label="Components" value={ticket.components.join(", ")} />
        <Meta label="Fix versions" value={ticket.fixVersions.join(", ")} />
        <Meta label="Parent" value={ticket.parent ? `${ticket.parent.key} – ${ticket.parent.summary}` : ""} />
        {ticket.links.length > 0 && (
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">Linked issues</div>
            <ul className="space-y-1 text-xs">
              {ticket.links.map((l, i) => (
                <li key={i}>
                  <span className="text-muted-foreground">{l.direction}</span> <span className="font-mono">{l.key}</span> {l.summary}
                </li>
              ))}
            </ul>
          </div>
        )}
        {ticket.subtasks.length > 0 && (
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">Sub-tasks</div>
            <ul className="space-y-1 text-xs">
              {ticket.subtasks.map((s) => (
                <li key={s.key}>
                  <span className="font-mono">{s.key}</span> {s.summary} <span className="text-muted-foreground">({s.status})</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div>
      <div className="mb-0.5 text-xs font-medium text-muted-foreground">{label}</div>
      <div className="text-xs">{value}</div>
    </div>
  );
}

function RunHistory({ change }: { change: SpecChangeView }) {
  if (!change.runs.length) return null;
  return (
    <div className="rounded-xl border bg-card">
      <div className="border-b px-4 py-2 text-sm font-semibold">Run history</div>
      <ul className="divide-y">
        {change.runs.map((r) => (
          <li key={r.id} className="space-y-1 px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.kind === "GENERATE" ? "Generate" : "Refine"}</span>
              <span
                className={cn(
                  "rounded px-1.5 py-0.5 text-[10px] font-semibold",
                  r.status === "SUCCEEDED" && "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
                  (r.status === "FAILED" || r.status === "CANCELLED") && "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
                  r.status === "RUNNING" && "bg-amber-100 text-amber-800",
                  r.status === "UNDONE" && "bg-muted text-muted-foreground line-through",
                )}
              >
                {r.status}
              </span>
              <span className="text-muted-foreground">{new Date(r.startedAt).toLocaleString()}</span>
              {r.model && <span className="text-muted-foreground">· {r.model}</span>}
              {r.finishedAt && (
                <span className="text-muted-foreground">· {Math.round((new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) / 1000)}s</span>
              )}
            </div>
            {r.instruction && <p className="text-muted-foreground italic">“{r.instruction}”</p>}
            {r.changes.length > 0 && <p className="text-muted-foreground">{r.changes.map((c) => `${c.path} (${c.action})`).join(", ")}</p>}
            {r.error && <p className="text-red-600">{r.error}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
