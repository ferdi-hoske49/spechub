"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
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
  Hammer,
  GitPullRequest,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Markdown } from "@/components/markdown";
import { JiraStatusPill, SpecStatusBadge } from "@/components/status";
import { TicketStageMenu } from "@/components/overview/ticket-stage-menu";
import { ImplementPanel } from "@/components/implement/implement-panel";
import { SpecViewer } from "@/components/spec-viewer/spec-viewer";
import { HumanInvolvement } from "@/components/spec-viewer/human-involvement";
import { SpecRefinement } from "@/components/spec-refinement/spec-refinement";
import { AgentActivity } from "@/components/agent-activity/agent-activity";
import { api, fetcher } from "@/lib/client/api";
import { useRunEvents } from "@/hooks/use-run-events";
import { cn } from "@/lib/utils";
import type { TicketDetail } from "@/lib/jira/types";
import { TRACKER_LABEL } from "@/lib/tickets/types";
import type { SpecChangeView, ValidationView } from "@/lib/specs/types";
import type { ProjectView } from "@/lib/projects";
import { SCM_LABEL, type ExistingDetection, type ScmKind } from "@/lib/scm/types";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { TicketStage } from "@/components/workspace/workspace";

// Repo picker values are provider-qualified: "github:owner/repo" / "gitlab:group/sub/project".
const repoValue = (r: { provider: ScmKind; fullName: string }) => `${r.provider}:${r.fullName}`;
const parseRepoValue = (v: string) => {
  const i = v.indexOf(":");
  return { provider: v.slice(0, i) as ScmKind, repository: v.slice(i + 1) };
};

// "auto" = the agent decides which project repositories get an OpenSpec change (primary: the project's first repository).
const AUTO = "__auto";

type Action = "generate" | "refine" | "undo" | "validate" | "publish" | "cancel" | "discard" | "import" | "adopt" | "mr" | null;

export function TicketDetails({
  stage,
  project,
  issueKey,
  onChangesUpdated,
}: {
  /** specs = write / refine / publish the specs · implement = let Claude Code build the published specs */
  stage: TicketStage;
  project: ProjectView;
  issueKey: string;
  onChangesUpdated: () => void;
}) {
  const ticketUrl = `/api/projects/${encodeURIComponent(project.id)}/tickets/${encodeURIComponent(issueKey)}`;
  const specUrl = `/api/projects/${encodeURIComponent(project.id)}/tickets/${encodeURIComponent(issueKey)}/spec`;

  const ticketQ = useSWR<TicketDetail>(ticketUrl, fetcher, { revalidateOnFocus: false });
  const specQ = useSWR<{ change: SpecChangeView | null }>(specUrl, fetcher, {
    revalidateOnFocus: false,
    refreshInterval: (d) => (d?.change?.status === "GENERATING" ? 5000 : d?.change?.running ? 8000 : 0),
  });
  const change = specQ.data?.change ?? null;
  const status = change?.status ?? "NONE";
  const showDetection = specQ.data !== undefined && (!change || change.status === "ERROR");
  const existingQ = useSWR<ExistingDetection>(showDetection ? `${specUrl}/existing` : null, fetcher, { revalidateOnFocus: false });

  const [action, setAction] = useState<Action>(null);
  // Target of (re-)generation: "auto" (multi-repository projects) or one repository; defaults to the failed change's choice.
  const multiRepoProject = project.repositories.length > 1;
  const [repoChoice, setRepoChoice] = useState<string | null>(null);
  const targetRepo =
    repoChoice ??
    (multiRepoProject && (!change || change.repoScope === "auto")
      ? AUTO
      : change
        ? repoValue({ provider: change.repoProvider, fullName: change.repository })
        : project.repositories[0]
          ? repoValue(project.repositories[0])
          : "");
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
    run("generate", () =>
      api(`${specUrl}/generate`, {
        method: "POST",
        json: targetRepo === AUTO ? { scope: "auto" } : targetRepo ? { ...parseRepoValue(targetRepo), scope: "single" } : {},
      }),
    ).then((ok) => ok && setTab("activity"));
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
      const r = await api<{ branch: string; branchUrl: string; branches: { repository: string }[] }>(`${specUrl}/publish`, { method: "POST" });
      toast.success(r.branches.length > 1 ? `Branch ${r.branch} created in ${r.branches.length} repositories` : `Branch ${r.branch} created`, {
        action: { label: "Open", onClick: () => window.open(r.branchUrl, "_blank", "noopener") },
      });
    });
  const createMr = () =>
    run("mr", async () => {
      const r = await api<{ mergeRequests: { repository: string; url: string; created: boolean }[] }>(`${specUrl}/implement/merge-request`, { method: "POST" });
      const first = r.mergeRequests[0];
      toast.success(r.mergeRequests.some((m) => m.created) ? "Draft created" : "Already exists", {
        action: first ? { label: "Open", onClick: () => window.open(first.url, "_blank", "noopener") } : undefined,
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
  const adopt = () =>
    run("adopt", async () => {
      const r = await api<{ adopted: boolean; message?: string; branches?: { repository: string; branch: string }[] }>(`${specUrl}/adopt`, { method: "POST" });
      if (!r.adopted) throw new Error(r.message ?? "Nothing to take over.");
      toast.success(`Taken over: ${r.branches!.map((b) => b.branch).join(", ")}`);
    });
  const repoPicker =
    multiRepoProject ? (
      <RepoPicker repositories={project.repositories} value={targetRepo} onChange={setRepoChoice} disabled={action !== null} />
    ) : null;

  const ticket = ticketQ.data;
  const hasArtifacts = !!change?.artifacts.length;
  const activeTab = tab ?? (status === "GENERATING" || change?.running ? "activity" : hasArtifacts ? "specs" : "ticket");
  const ticketQuery = `project=${encodeURIComponent(project.id)}&issue=${encodeURIComponent(issueKey)}`;
  const busy = action !== null;

  return (
    <div className="h-full overflow-y-auto">
      <div className={cn("mx-auto max-w-6xl space-y-5 p-6", stage === "implement" && "2xl:max-w-[1600px]")}>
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
          <div className="flex shrink-0 items-center gap-2">
            <TicketStageMenu projectId={project.id} issueKey={issueKey} onMoved={() => void Promise.all([ticketQ.mutate(), onChangesUpdated()])} />
            <Button variant="outline" size="sm" onClick={() => void Promise.all([ticketQ.mutate(), specQ.mutate(), existingQ.mutate()])} title={`Reload ticket from ${TRACKER_LABEL[project.tracker]}`}>
              <RefreshCw className={cn(ticketQ.isValidating && "animate-spin")} /> Refresh
            </Button>
          </div>
        </div>

        {/* Implement stage: needs published specs */}
        {stage === "implement" && specQ.data && status !== "PUBLISHED" && (
          <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 shadow-xs">
            <FileCode2 className="size-5 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{status === "NONE" ? "No specs yet" : "Specs are not published yet"}</div>
              <div className="text-xs text-muted-foreground">Claude Code implements the published OpenSpec change – write and publish the specs first.</div>
            </div>
            <Button asChild size="sm">
              <Link href={`/specs?${ticketQuery}`}>Go to Specs</Link>
            </Button>
          </section>
        )}

        {/* Status / action panel (Specs stage) */}
        {stage === "specs" && (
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
                issueKey={issueKey}
                onMoved={() => void ticketQ.mutate()}
                detection={existingQ.data}
                detectionLoading={existingQ.isLoading}
                detectionError={existingQ.error}
                onImport={importSpecs}
                onAdopt={adopt}
              />
            ) : status === "GENERATING" ? (
              <div className="flex flex-wrap items-center gap-3">
                <Loader2 className="size-5 animate-spin text-amber-600" />
                <div className="flex-1">
                  <div className="font-medium">{change?.runs[0]?.kind === "REFINE" ? "Agent is updating the specs…" : "Agent is generating the specs…"}</div>
                  <div className="text-xs text-muted-foreground">
                    {change?.repoScope === "auto"
                      ? `Analysing the ticket and all ${project.repositories.length} project repositories – the agent writes a change into every repository that needs code changes.`
                      : `Analysing ticket and repository ${change?.repository}@${change?.baseBranch}.`}{" "}
                    You can follow every step in the activity log.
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
                  <ExistingList detection={existingQ.data} onImport={importSpecs} onAdopt={adopt} adopting={action === "adopt"} busy={busy} multiRepo={project.repositories.length > 1} />
                )}
              </div>
            ) : status === "PUBLISHED" && change ? (
              <PublishedPanel change={change} onDiscard={discard} busy={busy || change.running} />
            ) : change ? (
              <DraftPanel change={change} action={action} busy={busy} onValidate={validate} onUndo={undo} onPublish={publish} onDiscard={discard} />
            ) : null}
          </section>
        )}

        {stage === "specs" && status === "PUBLISHED" && change && (
          <section className="flex flex-wrap items-center gap-3 rounded-xl border border-violet-200 bg-violet-50/60 p-4 dark:border-violet-900 dark:bg-violet-950/20">
            <Hammer className="size-5 text-violet-600" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">Next: Implement</div>
              <div className="text-xs text-muted-foreground">The specs are on the feature branch. Check it out, hand the command to Claude Code and follow the tasks, commits and changed files.</div>
            </div>
            <Button asChild size="sm">
              <Link href={`/implement?${ticketQuery}`}>
                <Hammer /> Go to Implement
              </Link>
            </Button>
          </section>
        )}

        {stage === "implement" && status === "PUBLISHED" && change && (
          <ImplementPanel specUrl={specUrl} onCreateMr={createMr} creatingMr={action === "mr"} busy={busy} />
        )}

        {stage === "specs" && status === "DRAFT" && change && <HumanInvolvement artifacts={change.artifacts} />}

        {stage === "specs" && status === "DRAFT" && change && (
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
              Specs {hasArtifacts ? `(${change!.artifacts.length}${change!.repos.length > 1 ? ` · ${change!.repos.length} repos` : ""})` : ""}
            </TabsTrigger>
            <TabsTrigger value="ticket">Ticket</TabsTrigger>
            {stage === "specs" && (
              <TabsTrigger value="activity" disabled={!change}>
                Agent activity
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="specs" className="mt-3">
            {change && hasArtifacts && <SpecViewer changeId={change.changeId} artifacts={change.artifacts} lastRunChanges={change.lastRunChanges} />}
          </TabsContent>

          <TabsContent value="ticket" className="mt-3">
            {ticket ? <TicketContent ticket={ticket} /> : <Skeleton className="h-64 w-full" />}
          </TabsContent>

          <TabsContent value="activity" className="mt-3 space-y-4" hidden={stage !== "specs"}>
            {change && (
              <>
                <AgentActivity events={events} active={status === "GENERATING" || change.running} />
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
      <SelectTrigger
        size="sm"
        className="max-w-[28rem]"
        title="Where the specs are written. Auto: the agent creates an OpenSpec change in every repository that needs code changes. A single repository: only there; all project repositories are read as context."
      >
        <GitBranch className="size-3.5 text-muted-foreground" />
        <SelectValue placeholder="Target repository" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={AUTO}>
          All affected repositories <span className="text-muted-foreground">· agent decides</span>
        </SelectItem>
        <SelectSeparator />
        {repositories.map((r, i) => (
          <SelectItem key={repoValue(r)} value={repoValue(r)}>
            {r.fullName}
            <span className="text-muted-foreground">
              @{r.baseBranch} · {SCM_LABEL[r.provider]}
              {i === 0 ? " · primary" : ""} · only this repository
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
  issueKey,
  onMoved,
  detection,
  detectionLoading,
  detectionError,
  onImport,
  onAdopt,
}: {
  busy: boolean;
  action: Action;
  onGenerate: () => void;
  repoPicker: React.ReactNode;
  noRepository: boolean;
  projectId: string;
  issueKey: string;
  onMoved: () => void;
  detection?: ExistingDetection;
  detectionLoading: boolean;
  detectionError?: Error;
  onImport: (provider: ScmKind, repository: string, ref: string, path: string) => void;
  onAdopt: () => void;
}) {
  if (noRepository) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <FileCode2 className="size-5 text-muted-foreground" />
        <div className="flex-1 text-sm text-muted-foreground">This project has no repository yet. Add one to generate specs.</div>
        <TicketStageMenu projectId={projectId} issueKey={issueKey} label="Move through the pipeline…" onMoved={onMoved} />
        <Button asChild size="sm" variant="outline">
          <a href={`/settings/projects?id=${encodeURIComponent(projectId)}`}>Edit project</a>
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
        <TicketStageMenu projectId={projectId} issueKey={issueKey} label="No code ticket (e.g. ADR)…" onMoved={onMoved} />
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
        <ExistingList detection={detection} onImport={onImport} onAdopt={onAdopt} adopting={action === "adopt"} busy={busy} multiRepo={!!repoPicker} />
      )}
    </div>
  );
}

function ExistingList({
  detection,
  onImport,
  onAdopt,
  adopting,
  busy,
  multiRepo,
}: {
  detection: ExistingDetection;
  onImport: (provider: ScmKind, repository: string, ref: string, path: string) => void;
  onAdopt: () => void;
  adopting: boolean;
  busy: boolean;
  multiRepo: boolean;
}) {
  const branchOf = (repository: string, name: string) => detection.branches.find((b) => b.repository === repository && b.name === name);
  // Work started outside SpecHub: specs on a ticket branch → take over branch, specs and pull/merge request in one go.
  const adoptable = detection.specs.some((s) => s.source === "branch" && !s.archived);
  return (
    <Alert>
      <AlertTriangle />
      <AlertTitle>Existing specs / branches found for this ticket</AlertTitle>
      <AlertDescription>
        {adoptable && (
          <div className="mt-1 flex w-full flex-wrap items-center gap-2 text-xs">
            <span className="flex-1">Work on this ticket started outside SpecHub. Take it over – SpecHub follows the branch, its tasks and its pull/merge request from here.</span>
            <Button size="xs" disabled={busy} onClick={onAdopt}>
              {adopting ? <Loader2 className="animate-spin" /> : <Download />} Take over
            </Button>
          </div>
        )}
        <ul className="mt-1 w-full space-y-1.5">
          {detection.specs.map((s) => {
            const mr = s.source === "branch" ? branchOf(s.repository, s.ref)?.mr : null;
            return (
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
                  {s.matchedBy === "branch" ? " · added on the ticket branch" : ""}
                </span>
                {mr && <MrChip mr={mr} provider={s.provider} />}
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
            );
          })}
          {detection.branches
            .filter((b) => !detection.specs.some((s) => s.repository === b.repository && s.ref === b.name))
            .map((b) => (
              <li key={`${b.repository}:${b.name}`} className="flex flex-wrap items-center gap-2 text-xs">
                <GitBranch className="size-3" />
                {multiRepo && <span className="font-medium">{b.repository}</span>}
                <code>{b.name}</code>
                <span className="text-muted-foreground">(no OpenSpec change on this branch)</span>
                {b.mr && <MrChip mr={b.mr} provider={b.provider} />}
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

function MrChip({ mr, provider }: { mr: NonNullable<ExistingDetection["branches"][number]["mr"]>; provider: ScmKind }) {
  const label = mr.state === "merged" ? "merged" : mr.draft ? "draft" : "open";
  return (
    <a href={mr.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 hover:bg-muted">
      <GitPullRequest className="size-3" />
      {provider === "gitlab" ? "!" : "#"}
      {mr.number} · {label}
    </a>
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
          {change.repos.length > 1 ? (
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {change.repos.map((r) => (
                <li key={r.key} className="flex flex-wrap items-center gap-1.5">
                  {r.branch ? <CheckCircle2 className="size-3 text-emerald-600" /> : <GitBranch className="size-3" />}
                  <code>{r.fullName}</code> → <code>{r.plannedBranch}</code> from <code>{r.baseBranch}</code>
                  <span>
                    · {r.artifactCount} file{r.artifactCount === 1 ? "" : "s"}
                  </span>
                  {r.valid === false && <span className="text-red-600">· invalid</span>}
                  {r.branch && <span className="text-emerald-700 dark:text-emerald-400">· branch created</span>}
                </li>
              ))}
            </ul>
          ) : (
            <div className="truncate text-xs text-muted-foreground">
              <code>openspec/changes/{change.changeId}/</code> → branch <code>{change.plannedBranch}</code> in <code>{change.repository}</code> from{" "}
              <code>{change.baseBranch}</code>
            </div>
          )}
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
            {action === "publish" ? <Loader2 className="animate-spin" /> : <GitBranch />} Create Branch{change.repos.length > 1 ? "es" : ""}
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
            {lastRun.changes.length > 0 && ` · ${lastRun.changes.map(changeLabel).join(", ")}`}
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
  const repos = change.repos.filter((r) => r.branch);
  const multi = repos.length > 1;
  const handover = `git fetch origin && git switch ${change.branch}\n# then ask your coding agent:\n# "Implement the OpenSpec change openspec/changes/${change.changeId} – work through tasks.md and tick off each task."`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <GitBranch className="size-5 text-emerald-600" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">
            Published to <code className="rounded bg-muted px-1">{change.branch}</code>
            {multi ? ` in ${repos.length} repositories` : ""}
          </div>
          {multi ? (
            <ul className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
              {repos.map((r) => (
                <li key={r.key} className="flex flex-wrap items-center gap-1.5">
                  {SCM_LABEL[r.provider]} · {r.fullName}
                  {r.publishedCommitSha ? ` · commit ${r.publishedCommitSha.slice(0, 7)}` : ""}
                  {r.branchUrl && (
                    <a href={r.branchUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-foreground">
                      <ExternalLink className="size-3" />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-xs text-muted-foreground">
              {SCM_LABEL[change.repoProvider]} · {change.repository}
              {change.publishedCommitSha ? ` · commit ${change.publishedCommitSha.slice(0, 7)}` : ""}
              {change.publishedAt ? ` · ${new Date(change.publishedAt).toLocaleString()}` : ""}
            </div>
          )}
        </div>
        <Button size="sm" variant="ghost" onClick={onDiscard} disabled={busy} title="Remove local record (and implementation workspaces)">
          <Trash2 />
        </Button>
        {!multi && change.branchUrl && (
          <Button asChild size="sm" variant="outline">
            <a href={change.branchUrl} target="_blank" rel="noreferrer">
              <ExternalLink /> Open {SCM_LABEL[change.repoProvider]} Branch
            </a>
          </Button>
        )}
      </div>
      <details className="relative rounded-md border bg-muted/40 px-3 py-2">
        <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground uppercase select-none">Manual handover (implement locally instead)</summary>
        <pre className="mt-2 font-mono text-[12px] whitespace-pre-wrap">{handover}</pre>
        <Button
          size="icon-xs"
          variant="ghost"
          className="absolute top-1.5 right-2"
          onClick={() => {
            void navigator.clipboard.writeText(handover);
            toast.success("Copied");
          }}
        >
          <Copy />
        </Button>
      </details>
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
            <p className="text-sm text-muted-foreground">
              {ticket.tracker === "github"
                ? "No “Acceptance criteria” section in the issue description – the agent will derive them from the description."
                : "No dedicated acceptance criteria field found – the agent will derive them from the description."}
            </p>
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
        {ticket.repository && <Meta label="Repository" value={ticket.repository} />}
        <Meta label="Labels" value={ticket.labels.join(", ")} />
        {ticket.tracker !== "github" && <Meta label="Components" value={ticket.components.join(", ")} />}
        <Meta label={ticket.tracker === "github" ? "Milestone" : "Fix versions"} value={ticket.fixVersions.join(", ")} />
        <Meta label="Parent" value={ticket.parent ? `${ticket.parent.key} – ${ticket.parent.summary}` : ""} />
        {ticket.links.length > 0 && (
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">{ticket.tracker === "github" ? "Linked pull requests" : "Linked issues"}</div>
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
            <div className="mb-1 text-xs font-medium text-muted-foreground">{ticket.tracker === "github" ? "Sub-issues" : "Sub-tasks"}</div>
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

function changeLabel(c: { path: string; action: string; repository?: string }) {
  return `${c.repository ? `${c.repository}: ` : ""}${c.path} (${c.action})`;
}

function formatDuration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 120) return `${s}s`;
  const m = Math.round(s / 60);
  return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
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
              <span className="font-medium">{r.kind === "GENERATE" ? "Generate" : r.kind === "REFINE" ? "Refine" : r.instruction ? "Implement (follow-up)" : "Implement"}</span>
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
              {r.finishedAt && <span className="text-muted-foreground">· {formatDuration(new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime())}</span>}
              {r.costUsd != null && <span className="text-muted-foreground">· ${r.costUsd.toFixed(2)}</span>}
            </div>
            {r.instruction && <p className="text-muted-foreground italic">“{r.instruction}”</p>}
            {r.changes.length > 0 && <p className="text-muted-foreground">{r.changes.map(changeLabel).join(", ")}</p>}
            {r.error && <p className="text-red-600">{r.error}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
