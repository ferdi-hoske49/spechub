"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import useSWR, { useSWRConfig } from "swr";
import { toast } from "sonner";
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  ChevronRight,
  FolderKanban,
  GitBranch,
  GitMerge,
  Check,
  ExternalLink,
  Eye,
  GitMerge as MergeIcon,
  Hourglass,
  ThumbsUp,
  RefreshCcw,
  Hand,
  Loader2,
  MoveRight,
  RefreshCw,
  Undo2,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkspace } from "@/components/workspace-provider";
import { AuthorStateBadge, ProviderChip, ReviewStatusBadge, mrRef, timeAgo } from "@/components/reviews/review-meta";
import { JiraStatusPill, SpecStatusBadge } from "@/components/status";
import { TRACKER_LABEL } from "@/lib/tickets/types";
import { api, fetcher } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import { workspaceLabel } from "@/lib/workspaces";
import { COLUMN, moveTicketStage } from "@/components/overview/stage-meta";
import { STAGES, isArchived, ARCHIVE_AFTER_DAYS, type OverviewCard, type OverviewPr, type OverviewView, type Stage } from "@/lib/overview/types";


/** One color per project (assigned by position, so projects of a workspace never share one until the palette runs out). */
const PROJECT_COLORS = [
  { chip: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300", dot: "bg-sky-500" },
  { chip: "bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-950 dark:text-fuchsia-300", dot: "bg-fuchsia-500" },
  { chip: "bg-lime-100 text-lime-800 dark:bg-lime-950 dark:text-lime-300", dot: "bg-lime-500" },
  { chip: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300", dot: "bg-orange-500" },
  { chip: "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300", dot: "bg-teal-500" },
  { chip: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300", dot: "bg-rose-500" },
  { chip: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300", dot: "bg-indigo-500" },
  { chip: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300", dot: "bg-amber-500" },
];
type ProjectColors = Map<string, (typeof PROJECT_COLORS)[number]>;

const ticketQuery = (c: OverviewCard) => `project=${encodeURIComponent(c.projectId)}&issue=${encodeURIComponent(c.issueKey)}`;
const prQuery = (p: { provider: string; repository: string; number: number }) => `provider=${p.provider}&repo=${encodeURIComponent(p.repository)}&number=${p.number}`;

/** Where a click on the card leads – the page of the stage the ticket is in. */
function cardHref(c: OverviewCard): string {
  if (c.reviewRequest) return `/reviews?${prQuery(c.reviewRequest)}`;
  if (c.mrOnly && c.prs[0]) return `/reviews?${prQuery(c.prs[0])}`;
  if (c.fromJira && !c.prs.length) return `/specs?${ticketQuery(c)}`; // no specs yet – start there
  switch (c.stage) {
    case "ticket":
    case "specs":
      return `/specs?${ticketQuery(c)}`;
    case "review":
    case "pr": {
      const pr = c.prs.find((p) => p.state !== "merged" && p.state !== "unknown");
      return pr ? `/reviews?${prQuery(pr)}` : `/implement?${ticketQuery(c)}`;
    }
    default:
      return `/implement?${ticketQuery(c)}`;
  }
}

export function PipelineBoard() {
  const { workspace } = useWorkspace();
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const { data, error, isLoading, isValidating, mutate } = useSWR<OverviewView>(`/api/overview?workspace=${workspace}`, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    keepPreviousData: false,
    refreshInterval: (d) => (d?.cards.some((c) => c.running) ? 8000 : 60_000),
  });

  const colors: ProjectColors = useMemo(
    () => new Map((data?.projects ?? []).map((p, i) => [p.id, PROJECT_COLORS[i % PROJECT_COLORS.length]])),
    [data?.projects],
  );
  const filter = projectFilter && data?.projects.some((p) => p.id === projectFilter) ? projectFilter : null;
  const byStage = useMemo(() => {
    const map = new Map<Stage, OverviewCard[]>(STAGES.map((s) => [s, []]));
    for (const c of data?.cards ?? []) if ((!filter || c.projectId === filter) && (showArchived || !isArchived(c))) map.get(c.stage)!.push(c);
    // Needs attention first, then running, then most recently touched
    for (const list of map.values())
      list.sort(
        (a, b) =>
          Number(b.attention) - Number(a.attention) ||
          Number(!!b.reviewRequest) - Number(!!a.reviewRequest) ||
          Number(b.running) - Number(a.running) ||
          (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
      );
    return map;
  }, [data, filter, showArchived]);
  const archivedCount = (data?.cards ?? []).filter((c) => (!filter || c.projectId === filter) && isArchived(c)).length;

  const move = async (card: OverviewCard, stage: Stage | "auto") => {
    await moveTicketStage({ projectId: card.projectId, issueKey: card.issueKey, stage, baseStage: card.derivedStage });
    await mutate();
  };

  const toReview = (data?.cards ?? []).filter((c) => c.reviewRequest && (c.reviewRequest.state === "to-review" || c.reviewRequest.state === "updated")).length;
  const attention = (data?.cards ?? []).filter((c) => c.attention && c.stage !== "done").length;
  const running = (data?.cards ?? []).filter((c) => c.running).length;
  const problems = (data?.projects ?? []).filter((p) => p.error);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-6 py-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Overview · {workspaceLabel(workspace)}</h1>
          <p className="text-xs text-muted-foreground">
            Every ticket on its way from the board to the merge.
            {data && ` ${data.cards.filter((c) => c.stage !== "done" && !c.reviewRequest).length} in flight`}
            {toReview > 0 && ` · ${toReview} to review`}
            {running > 0 && ` · ${running} agent${running === 1 ? "" : "s"} running`}
            {attention > 0 && ` · ${attention} need${attention === 1 ? "s" : ""} attention`}
          </p>
        </div>
        <div className="flex-1" />
        {data && data.projects.length > 1 && (
          <div className="flex flex-wrap items-center gap-1">
            <FilterChip active={!filter} onClick={() => setProjectFilter(null)}>
              All projects
            </FilterChip>
            {data.projects.map((p) => (
              <FilterChip key={p.id} active={filter === p.id} onClick={() => setProjectFilter(p.id)}>
                <span className={cn("mr-1.5 inline-block size-1.5 rounded-full align-middle", colors.get(p.id)?.dot)} />
                {p.name}
              </FilterChip>
            ))}
          </div>
        )}
        <span className="text-[11px] text-muted-foreground">{data ? `Updated ${timeAgo(data.loadedAt)}` : ""}</span>
        <Button variant="outline" size="sm" onClick={() => void mutate()} disabled={isValidating} title="Reload tickets and pull request states">
          <RefreshCw className={cn(isValidating && "animate-spin")} /> Refresh
        </Button>
      </div>

      {(problems.length > 0 || (data?.warnings.length ?? 0) > 0) && (
        <div className="shrink-0 space-y-1 border-b bg-amber-50 px-6 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {problems.map((p) => (
            <div key={p.id} className="flex gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                <span className="font-semibold">{p.name}:</span> {p.error}
              </span>
            </div>
          ))}
          {data?.warnings.map((w) => (
            <div key={w} className="flex gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {error && !data ? (
        <p className="p-6 text-sm text-red-600">{error.message}</p>
      ) : isLoading || !data ? (
        <div className="flex min-h-0 flex-1 gap-3 p-4">
          {STAGES.map((s) => (
            <Skeleton key={s} className="h-64 min-w-[220px] flex-1" />
          ))}
        </div>
      ) : data.projects.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <FolderKanban className="size-8 text-muted-foreground" />
          <div>
            <p className="font-medium">No project in the {workspaceLabel(workspace)} workspace yet</p>
            <p className="text-sm text-muted-foreground">Create a project with a Jira board or a GitHub Project and one or more repositories.</p>
          </div>
          <Button asChild>
            <Link href="/settings/projects?id=new">Create project</Link>
          </Button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <div className="flex min-h-full w-max min-w-full items-stretch gap-1">
            {STAGES.map((stage, i) => (
              <Column key={stage} stage={stage} cards={byStage.get(stage) ?? []} colors={data.projects.length > 1 ? colors : null}
                onMove={move}
                last={i === STAGES.length - 1}
                archive={stage === "done" ? { count: archivedCount, shown: showArchived, toggle: () => setShowArchived((v) => !v) } : undefined}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground",
        active && "border-foreground/20 bg-muted font-medium text-foreground",
      )}
    >
      {children}
    </button>
  );
}

type MoveFn = (card: OverviewCard, stage: Stage | "auto") => void;

function Column({
  stage,
  cards,
  colors,
  onMove,
  last,
  archive,
}: {
  stage: Stage;
  cards: OverviewCard[];
  colors: ProjectColors | null;
  onMove: MoveFn;
  last: boolean;
  archive?: { count: number; shown: boolean; toggle: () => void };
}) {
  const meta = COLUMN[stage];
  const Icon = meta.icon;
  return (
    <>
      <section className="flex w-[264px] shrink-0 flex-col rounded-xl border bg-muted/20">
        <header className="space-y-0.5 border-b px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Icon className={cn("size-4", meta.accent)} />
            <h2 className="flex-1 text-sm font-semibold">{meta.label}</h2>
            <span className="rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground tabular-nums">{cards.length}</span>
          </div>
          <p className="text-[11px] text-muted-foreground">{meta.description}</p>
        </header>
        <ul className="flex-1 space-y-2 p-2">
          {cards.map((c) => (
            <li key={c.id}>
              <Card card={c} projectColor={colors?.get(c.projectId) ?? null} onMove={onMove} />
            </li>
          ))}
          {cards.length === 0 && <li className="px-2 py-6 text-center text-xs text-muted-foreground">Nothing here</li>}
        </ul>
        {archive && (archive.count > 0 || archive.shown) && (
          <footer className="border-t px-3 py-2 text-[11px] text-muted-foreground">
            <button onClick={archive.toggle} className="flex w-full items-center gap-1.5 text-left hover:text-foreground">
              <Archive className="size-3 shrink-0" />
              <span>
                {archive.shown ? "Hide" : "Show"} archived ({archive.count}) – merged more than {ARCHIVE_AFTER_DAYS} days ago
              </span>
            </button>
          </footer>
        )}
        {stage === "pr" && (
          <footer className="flex items-start gap-1.5 border-t px-3 py-2 text-[11px] text-muted-foreground">
            <Undo2 className="mt-0.5 size-3 shrink-0" />
            <span>
              Feedback sends a ticket <span className="font-medium text-foreground">back to Implement</span> – or you merge.
            </span>
          </footer>
        )}
      </section>
      {!last && (
        <div className="flex w-5 shrink-0 items-start justify-center pt-4 text-muted-foreground/60">
          <ChevronRight className="size-4" />
        </div>
      )}
    </>
  );
}

const PR_STATE_CLASS: Record<OverviewPr["state"], string> = {
  open: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  merged: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300",
  closed: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  unknown: "bg-muted text-muted-foreground",
};

function PrChip({ pr }: { pr: OverviewPr }) {
  const label = pr.state === "open" ? (pr.draft ? "Draft" : "Open") : pr.state === "unknown" ? "?" : pr.state === "merged" ? "Merged" : "Closed";
  return (
    <span className="flex min-w-0 items-center gap-1 text-[11px]" title={`${pr.repository} ${mrRef(pr.provider, pr.number)}${pr.linked ? " – linked by the ticket key in its branch name" : ""}`}>
      <ProviderChip provider={pr.provider} />
      <span className="min-w-0 truncate font-mono text-muted-foreground">
        {pr.repository.split("/").pop()} {mrRef(pr.provider, pr.number)}
      </span>
      <span className={cn("rounded-full px-1.5 py-px text-[10px] font-medium", pr.state === "open" && pr.draft ? "bg-muted text-muted-foreground" : PR_STATE_CLASS[pr.state])}>{label}</span>
      {pr.state === "open" && pr.author && pr.author.state !== "draft" && <AuthorStateBadge status={pr.author} compact />}
      {pr.linked && <GitBranch className="size-3 shrink-0 text-muted-foreground/70" aria-label="Linked by branch name" />}
    </span>
  );
}

const REVIEW_STATE = {
  "to-review": { label: "To review", icon: Eye, chip: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300", edge: "border-l-sky-500" },
  updated: { label: "Updated – review again", icon: RefreshCcw, chip: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300", edge: "border-l-amber-500" },
  waiting: { label: "Waiting for author", icon: Hourglass, chip: "bg-muted text-muted-foreground", edge: "border-l-slate-400" },
  approved: { label: "Approved", icon: ThumbsUp, chip: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300", edge: "border-l-emerald-500" },
} as const;

function ReviewRequestCard({ card, projectColor }: { card: OverviewCard; projectColor: (typeof PROJECT_COLORS)[number] | null }) {
  const rr = card.reviewRequest!;
  const st = REVIEW_STATE[rr.state];
  const StateIcon = st.icon;
  const { mutate } = useSWRConfig();
  const [merging, setMerging] = useState(false);
  const merge = async () => {
    if (!window.confirm(`Merge ${rr.repository} ${mrRef(rr.provider, rr.number)} "${card.summary}"?`)) return;
    setMerging(true);
    try {
      await api("/api/reviews/merge-requests/action", { method: "POST", json: { provider: rr.provider, repository: rr.repository, number: rr.number, action: "merge" } });
      toast.success(`${mrRef(rr.provider, rr.number)} merged`);
      await mutate((k) => typeof k === "string" && k.startsWith("/api/overview"));
    } catch (err) {
      toast.error((err as Error).message, { duration: 10_000 });
    } finally {
      setMerging(false);
    }
  };
  return (
    <div className={cn("overflow-hidden rounded-lg border border-l-2 bg-card shadow-xs transition-colors hover:border-foreground/25", st.edge)}>
      <Link href={cardHref(card)} className="block space-y-1.5 px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <span className={cn("flex items-center gap-1 rounded-full px-1.5 py-px text-[10px] font-medium", st.chip)}>
            <StateIcon className="size-3" /> {st.label}
          </span>
          {projectColor && <span className={cn("min-w-0 truncate rounded px-1.5 py-px text-[10px] font-medium", projectColor.chip)}>{card.projectName}</span>}
          <span className="flex-1" />
          {rr.draft && <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">Draft</span>}
          {rr.review && <ReviewStatusBadge status={rr.review.status} rating={rr.review.rating} compact />}
        </div>
        <p className="line-clamp-2 text-[13px] leading-snug">{card.summary}</p>
        <div className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
          <ProviderChip provider={rr.provider} />
          <span className="min-w-0 truncate font-mono" title={rr.repository}>
            {rr.repository.split("/").pop()} {mrRef(rr.provider, rr.number)}
          </span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          {rr.author}
          {card.updatedAt ? ` · updated ${timeAgo(card.updatedAt)}` : ""}
        </p>
      </Link>
      {rr.state === "approved" && !rr.draft && (
        <div className="border-t px-3 py-1.5">
          <Button size="xs" variant="outline" onClick={() => void merge()} disabled={merging}>
            {merging ? <Loader2 className="animate-spin" /> : <MergeIcon />} Merge
          </Button>
        </div>
      )}
    </div>
  );
}

function MoveMenu({ card, onMove }: { card: OverviewCard; onMove: MoveFn }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" className="absolute top-1.5 right-1.5 text-muted-foreground opacity-50 hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100" title="Move to another stage">
          <MoveRight />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel>Move {card.issueKey} to…</DropdownMenuLabel>
        {STAGES.map((s) => {
          const Icon = COLUMN[s].icon;
          return (
            <DropdownMenuItem key={s} onSelect={() => onMove(card, s)}>
              <Icon className={COLUMN[s].accent} />
              <span className="flex-1">{COLUMN[s].label}</span>
              {s === card.stage && <Check className="text-muted-foreground" />}
            </DropdownMenuItem>
          );
        })}
        {card.manual && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onMove(card, "auto")}>
              <Undo2 /> Back to automatic ({COLUMN[card.derivedStage].label})
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Card({ card, projectColor, onMove }: { card: OverviewCard; projectColor: (typeof PROJECT_COLORS)[number] | null; onMove: MoveFn }) {
  if (card.reviewRequest) return <ReviewRequestCard card={card} projectColor={projectColor} />;
  const feedbackPrs = card.fromJira || card.mrOnly ? [] : card.prs.filter((p) => p.author?.state === "feedback");
  const openPrs = card.prs.filter((p) => p.state === "open" && p.url);
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-lg border bg-card shadow-xs transition-colors hover:border-foreground/25",
        card.attention && "border-l-2 border-l-orange-500",
        card.manual && "border-l-2 border-l-sky-400",
      )}
    >
      {!card.mrOnly && <MoveMenu card={card} onMove={onMove} />}
      <Link href={cardHref(card)} className="block space-y-1.5 px-3 py-2.5 pr-9">
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] font-medium text-muted-foreground">{card.issueKey}</span>
          {projectColor && <span className={cn("min-w-0 truncate rounded px-1.5 py-px text-[10px] font-medium", projectColor.chip)}>{card.projectName}</span>}
          {card.manual && <Hand className="size-3 shrink-0 text-sky-600" aria-label="Moved by hand" />}
          <span className="flex-1" />
          {card.running && <Loader2 className="size-3.5 animate-spin text-amber-600" aria-label="Agent running" />}
          {card.specStatus && card.stage === "specs" && <SpecStatusBadge status={card.specStatus} compact />}
          {card.tasks && card.tasks.total > 0 && (card.stage === "implement" || card.stage === "review") && (
            <span className="rounded-full bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground tabular-nums" title="Tasks done">
              {card.tasks.complete}/{card.tasks.total}
            </span>
          )}
          {card.tasks && card.tasks.humanOpen > 0 && card.stage !== "done" && (
            <span
              className="inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-1.5 py-px text-[10px] font-medium text-violet-800 tabular-nums dark:bg-violet-950 dark:text-violet-300"
              title={`${card.tasks.humanOpen} open task${card.tasks.humanOpen === 1 ? "" : "s"} for you ([human] in tasks.md)`}
            >
              <UserRound className="size-2.5" />
              {card.tasks.humanOpen}
            </span>
          )}
          {card.fromJira && card.jiraStatus && <JiraStatusPill status={card.jiraStatus} category={card.stage === "done" ? "done" : card.stage === "ticket" ? "new" : "indeterminate"} />}
        </div>
        <p className="line-clamp-2 text-[13px] leading-snug">{card.summary ?? <span className="text-muted-foreground italic">Title unavailable</span>}</p>
        {card.note && <p className={cn("line-clamp-2 text-[11px]", card.attention ? "text-orange-700 dark:text-orange-400" : "text-muted-foreground")}>{card.note}</p>}
        {card.jiraProblem && (
          <p className="flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-400" title={card.jiraProblem}>
            <AlertTriangle className="mt-0.5 size-3 shrink-0" />
            <span className="line-clamp-2">{TRACKER_LABEL[card.tracker ?? "jira"]} not updated: {card.jiraProblem}</span>
          </p>
        )}
        {card.prs.length > 0 && (
          <div className="space-y-1">
            {card.prs.map((p) => (
              <PrChip key={`${p.provider}:${p.repository}:${p.number}`} pr={p} />
            ))}
          </div>
        )}
      </Link>
      {card.jiraUrl && (
        <a
          href={card.jiraUrl}
          target="_blank"
          rel="noreferrer"
          title={`Open ${card.issueKey} in ${TRACKER_LABEL[card.tracker ?? "jira"]}`}
          className="absolute right-2 bottom-2 text-muted-foreground opacity-50 hover:opacity-100"
        >
          <ExternalLink className="size-3" />
        </a>
      )}
      {card.stage === "pr" && (
        <div className="flex flex-wrap items-center gap-1 border-t bg-muted/30 px-2 py-1.5">
          {feedbackPrs.length > 0 && (
            <Button asChild size="xs" variant="outline" title="Apply the feedback as a follow-up change in Implement">
              <Link href={`/implement?${ticketQuery(card)}`}>
                <Undo2 /> Back to Implement
              </Link>
            </Button>
          )}
          {openPrs.map((pr) => (
            <Button key={`${pr.provider}:${pr.repository}:${pr.number}`} asChild size="xs" variant={feedbackPrs.length || openPrs.length > 1 ? "ghost" : "outline"} title={`Open ${pr.repository} ${mrRef(pr.provider, pr.number)} to merge it`}>
              <a href={pr.url} target="_blank" rel="noreferrer">
                <GitMerge /> Merge{openPrs.length > 1 ? ` ${pr.repository.split("/").pop()}` : ""} <ArrowRight className="size-3 opacity-60" />
              </a>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
