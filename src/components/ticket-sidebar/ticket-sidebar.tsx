"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, FolderKanban, RefreshCw, Search, Settings, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { JiraStatusPill, SpecStatusBadge } from "@/components/status";
import { cn } from "@/lib/utils";
import type { BoardTickets, TicketGroup, TicketSummary } from "@/lib/jira/types";
import { TRACKER_LABEL } from "@/lib/tickets/types";
import type { ChangeSummary } from "@/lib/specs/types";
import type { ProjectView } from "@/lib/projects";
import type { TicketStage } from "@/components/workspace/workspace";

interface Props {
  /** specs = all tickets of the board · implement = only tickets whose specs are published */
  stage: TicketStage;
  projects: ProjectView[];
  project: ProjectView;
  onSelectProject: (id: string) => void;
  onOnlyMineChange: (onlyMine: boolean) => void;
  data: BoardTickets | undefined;
  error: Error | undefined;
  loading: boolean;
  changes: ChangeSummary[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onRefresh: () => void;
}

const GROUP_LABEL: Record<TicketGroup["kind"], string> = {
  active: "Active sprint",
  future: "Future sprint",
  closed: "Closed sprint",
  backlog: "Backlog",
  board: "Board",
};

/** Stages after which a ticket without SpecHub specs needs none any more (moved there by hand as a no-code ticket, e.g. an ADR). */
const PAST_SPECS = new Set(["implement", "review", "pr", "done"]);

/**
 * Specs page: tickets with specs in SpecHub always; others unless they are finished without code –
 * moved past "Specs" by hand on the board, or (not moved by hand) done in Jira.
 */
function needsSpecs(i: TicketSummary, changes: Map<string, unknown>, manualStages: Record<string, string> | undefined): boolean {
  if (changes.has(i.key)) return true;
  const manual = manualStages?.[i.key];
  return manual ? !PAST_SPECS.has(manual) : i.statusCategory !== "done";
}

export function TicketSidebar({ stage, projects, project, onSelectProject, onOnlyMineChange, data, error, loading, changes, selectedKey, onSelect, onRefresh }: Props) {
  const [query, setQuery] = useState("");
  const changeMap = useMemo(() => new Map(changes.map((c) => [c.issueKey, c])), [changes]);

  const groups = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const inStage = (i: TicketSummary) => (stage === "specs" ? needsSpecs(i, changeMap, data.manualStages) : changeMap.get(i.key)?.status === "PUBLISHED");
    return data.groups
      .map((g) => ({
        ...g,
        issues: g.issues.filter(
          (i) =>
            // A search also finds tickets the stage hides (e.g. a no-code ticket that is done).
            q ? (stage === "specs" || inStage(i)) && (i.key.toLowerCase().includes(q) || i.summary.toLowerCase().includes(q) || (i.assignee ?? "").toLowerCase().includes(q)) : inStage(i),
        ),
      }))
      .filter((g) => g.issues.length > 0);
  }, [data, query, stage, changeMap]);

  const noBoard = error && /No (Jira board|GitHub Project) selected/i.test(error.message);
  const source = TRACKER_LABEL[project.tracker];
  const notConfigured = error && /not configured/i.test(error.message);
  const total = groups.reduce((n, g) => n + g.issues.length, 0);

  return (
    <aside className="flex w-[360px] shrink-0 flex-col border-r bg-muted/20">
      <div className="space-y-2 border-b p-3">
        <div className="flex items-center gap-1">
          <Select value={project.id} onValueChange={onSelectProject}>
            <SelectTrigger className="h-8 min-w-0 flex-1 font-semibold">
              <FolderKanban className="size-3.5 text-muted-foreground" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button asChild variant="ghost" size="icon-sm" title="Edit project">
            <Link href={`/settings/projects?id=${encodeURIComponent(project.id)}`}>
              <Settings />
            </Link>
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={onRefresh} disabled={loading} title={`Reload tickets from ${source}`}>
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="min-w-0 truncate">
            {data
              ? `${data.board.name} · ${total} ticket${total === 1 ? "" : "s"} · ${new Date(data.loadedAt).toLocaleTimeString()}`
              : loading
                ? "Loading…"
                : project.boardName}
          </span>
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5" title={project.tracker === "github" ? "Only issues assigned to the GitHub account of the token" : "Only issues assigned to your Jira account (assignee = currentUser())"}>
            <UserRound className="size-3" /> Only mine
            <Switch size="sm" checked={project.onlyMyTickets} onCheckedChange={onOnlyMineChange} />
          </label>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search key, title, assignee…" className="h-8 pl-8 text-sm" />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && !data && (
          <div className="space-y-2 p-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        )}

        {error && !data && (
          <div className="space-y-3 p-4 text-sm">
            <p className="text-muted-foreground">
              {noBoard
                ? `Select a ${project.tracker === "github" ? "GitHub Project" : "Jira board"} for this project to see tickets.`
                : notConfigured
                  ? `Connect ${source} in Settings to see tickets.`
                  : error.message}
            </p>
            <Button asChild size="sm" variant="outline">
              <Link href={noBoard ? `/settings/projects?id=${encodeURIComponent(project.id)}` : "/settings"}>
                <Settings /> {noBoard ? "Edit project" : "Open Settings"}
              </Link>
            </Button>
          </div>
        )}

        {groups.map((g) => (
          <TicketGroupSection key={g.id} group={g} changeMap={changeMap} selectedKey={selectedKey} onSelect={onSelect} forceOpen={!!query} />
        ))}

        {data && groups.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">
            {query
              ? `No tickets match “${query}”.`
              : stage === "implement"
                ? "No ticket with published specs yet. Publish specs on the Specs page first."
                : data.onlyMine
                  ? "No open tickets assigned to you on this board – done tickets are hidden, search finds them."
                  : "No open tickets on this board – done tickets are hidden, search finds them."}
          </p>
        )}
      </div>
    </aside>
  );
}

function TicketGroupSection({
  group,
  changeMap,
  selectedKey,
  onSelect,
  forceOpen,
}: {
  group: TicketGroup;
  changeMap: Map<string, ChangeSummary>;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  forceOpen: boolean;
}) {
  const [open, setOpen] = useState(group.kind !== "closed");
  const isOpen = forceOpen || open;
  const dates =
    group.startDate || group.endDate
      ? [group.startDate, group.endDate].map((d) => (d ? new Date(d).toLocaleDateString(undefined, { day: "2-digit", month: "short" }) : "?")).join(" – ")
      : null;
  return (
    <Collapsible open={isOpen} onOpenChange={setOpen} className="border-b">
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/60">
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-xs font-semibold">{group.name}</span>
            {group.kind === "active" && <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />}
          </div>
          <div className="text-[10px] tracking-wide text-muted-foreground uppercase">
            {GROUP_LABEL[group.kind]}
            {dates ? ` · ${dates}` : ""}
          </div>
        </div>
        <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground tabular-nums">
          {group.issues.length}
          {group.truncated ? "+" : ""}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {group.issues.length === 0 && <p className="px-9 pb-2 text-xs text-muted-foreground">No issues</p>}
        <ul className="pb-1">
          {group.issues.map((i) => (
            <TicketRow key={i.key} issue={i} change={changeMap.get(i.key)} selected={i.key === selectedKey} onSelect={onSelect} />
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function TicketRow({
  issue,
  change,
  selected,
  onSelect,
}: {
  issue: TicketSummary;
  change?: ChangeSummary;
  selected: boolean;
  onSelect: (key: string) => void;
}) {
  return (
    <li>
      <button
        onClick={() => onSelect(issue.key)}
        className={cn(
          "group flex w-full flex-col gap-1 border-l-2 border-transparent px-3 py-2 pl-[34px] text-left transition-colors hover:bg-muted/60",
          selected && "border-primary bg-muted",
        )}
      >
        <div className="flex items-center gap-1.5">
          {issue.issueTypeIconUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={issue.issueTypeIconUrl} alt={issue.issueType} title={issue.issueType}
              className="size-3.5"
              onError={(e) => (e.currentTarget.style.display = "none")}
            />
          ) : null}
          <span className="font-mono text-[11px] font-medium text-muted-foreground">{issue.key}</span>
          <span className="flex-1" />
          {change && <SpecStatusBadge status={change.status} compact />}
          <JiraStatusPill status={issue.status} category={issue.statusCategory} />
        </div>
        <span className="line-clamp-2 text-[13px] leading-snug">{issue.summary}</span>
      </button>
    </li>
  );
}
