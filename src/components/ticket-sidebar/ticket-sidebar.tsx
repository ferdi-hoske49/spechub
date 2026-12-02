"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, RefreshCw, Search, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { JiraStatusPill, SpecStatusBadge } from "@/components/status";
import { cn } from "@/lib/utils";
import type { BoardTickets, TicketGroup, TicketSummary } from "@/lib/jira/types";
import type { ChangeSummary } from "@/lib/specs/types";

interface Props {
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

export function TicketSidebar({ data, error, loading, changes, selectedKey, onSelect, onRefresh }: Props) {
  const [query, setQuery] = useState("");
  const changeMap = useMemo(() => new Map(changes.map((c) => [c.issueKey, c])), [changes]);

  const groups = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    if (!q) return data.groups;
    return data.groups
      .map((g) => ({
        ...g,
        issues: g.issues.filter(
          (i) => i.key.toLowerCase().includes(q) || i.summary.toLowerCase().includes(q) || (i.assignee ?? "").toLowerCase().includes(q),
        ),
      }))
      .filter((g) => g.issues.length > 0);
  }, [data, query]);

  const notConfigured = error && /not configured|No Jira board/i.test(error.message);

  return (
    <aside className="flex w-[360px] shrink-0 flex-col border-r bg-muted/20">
      <div className="space-y-2 border-b p-3">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{data?.board.name ?? "Jira Tickets"}</div>
            <div className="text-[11px] text-muted-foreground">
              {data ? `Loaded ${new Date(data.loadedAt).toLocaleTimeString()}` : loading ? "Loading…" : " "}
            </div>
          </div>
          <Button variant="ghost" size="icon-sm" onClick={onRefresh} disabled={loading} title="Reload tickets from Jira">
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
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
            <p className="text-muted-foreground">{notConfigured ? "Connect Jira and select a board to see tickets." : error.message}</p>
            <Button asChild size="sm" variant="outline">
              <Link href="/settings">
                <Settings /> Open Settings
              </Link>
            </Button>
          </div>
        )}

        {groups.map((g) => (
          <TicketGroupSection key={g.id} group={g} changeMap={changeMap} selectedKey={selectedKey} onSelect={onSelect} forceOpen={!!query} />
        ))}

        {data && groups.length === 0 && <p className="p-4 text-sm text-muted-foreground">No tickets match “{query}”.</p>}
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
