"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, Eye, FolderKanban, GitPullRequestArrow, RefreshCw, Search, Settings, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { SCM_LABEL } from "@/lib/scm/types";
import type { MergeRequestInbox, MergeRequestListItem } from "@/lib/review/types";
import { AuthorStateBadge, mrRef, MyStateBadge, ProviderChip, ReviewStatusBadge, timeAgo } from "./review-meta";

export const mrKeyOf = (m: { provider: string; repository: string; number: number }) => `${m.provider}:${m.repository}#${m.number}`;

interface Props {
  data: MergeRequestInbox | undefined;
  error: Error | undefined;
  loading: boolean;
  /** Limits the list to the repositories of a project (or all projects of the workspace / no limit). */
  scope?: { value: string; options: { value: string; label: string }[]; onChange: (value: string) => void; hidden: number; editHref: string | null };
  selectedKey: string | null;
  onSelect: (m: MergeRequestListItem) => void;
  onRefresh: () => void;
}

export function MrInbox({ data, error, loading, scope, selectedKey, onSelect, onRefresh }: Props) {
  const [query, setQuery] = useState("");
  const filter = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list: MergeRequestListItem[]) =>
      !q ? list : list.filter((m) => [m.title, m.repository, m.author, String(m.number)].some((v) => v.toLowerCase().includes(q)));
  }, [query]);

  const configured = data?.providers.filter((p) => p.configured) ?? [];
  const errors = data?.providers.filter((p) => p.error) ?? [];
  const total = (data?.authored.length ?? 0) + (data?.reviewRequested.length ?? 0);

  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-r bg-muted/20">
      <div className="space-y-2 border-b p-3">
        <div className="flex items-center gap-2">
          <GitPullRequestArrow className="size-4 text-muted-foreground" />
          <span className="flex-1 text-sm font-semibold">Pull & merge requests</span>
          <Button variant="ghost" size="icon-sm" onClick={onRefresh} disabled={loading} title="Reload from GitHub / GitLab">
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
        </div>
        <div className="text-[11px] text-muted-foreground">
          {data
            ? `${configured.map((p) => SCM_LABEL[p.provider]).join(" + ") || "No provider"} · ${total} open · ${new Date(data.loadedAt).toLocaleTimeString()}`
            : loading
              ? "Loading…"
              : ""}
        </div>
        {scope && (
          <div className="flex items-center gap-1">
            <Select value={scope.value} onValueChange={scope.onChange}>
              <SelectTrigger className="h-8 min-w-0 flex-1 font-semibold" title="Only pull/merge requests of the repositories of this project">
                <FolderKanban className="size-3.5 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {scope.options.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {scope.editHref && (
              <Button asChild variant="ghost" size="icon-sm" title="Edit project">
                <Link href={scope.editHref}>
                  <Settings />
                </Link>
              </Button>
            )}
          </div>
        )}
        {scope && scope.hidden > 0 && <div className="text-[11px] text-muted-foreground">{scope.hidden} from other repositories hidden</div>}
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search title, repository, author…" className="h-8 pl-8 text-sm" />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && !data && (
          <div className="space-y-2 p-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        )}
        {error && !data && <p className="p-4 text-sm text-red-600">{error.message}</p>}
        {data && !configured.length && (
          <div className="space-y-3 p-4 text-sm">
            <p className="text-muted-foreground">Connect GitHub and/or GitLab in Settings to see your pull and merge requests.</p>
            <Button asChild size="sm" variant="outline">
              <Link href="/settings">
                <Settings /> Open Settings
              </Link>
            </Button>
          </div>
        )}
        {errors.map((p) => (
          <div key={p.provider} className="flex gap-2 border-b bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>
              <span className="font-semibold">{SCM_LABEL[p.provider]}:</span> {p.error}
            </span>
          </div>
        ))}
        {data && configured.length > 0 && (
          <>
            <Group title="Review requests" icon={Eye} items={filter(data.reviewRequested)} selectedKey={selectedKey} onSelect={onSelect} empty="No review requests." />
            <Group title="Created by me" icon={GitPullRequestArrow} items={filter(data.authored)} selectedKey={selectedKey} onSelect={onSelect} empty="No open pull/merge requests." />
          </>
        )}
      </div>
    </aside>
  );
}

function Group({
  title,
  icon: Icon,
  items,
  selectedKey,
  onSelect,
  empty,
}: {
  title: string;
  icon: typeof Eye;
  items: MergeRequestListItem[];
  selectedKey: string | null;
  onSelect: (m: MergeRequestListItem) => void;
  empty: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-b">
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/60">
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <Icon className="size-3.5 text-muted-foreground" />
        <span className="flex-1 text-xs font-semibold">{title}</span>
        <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground tabular-nums">{items.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {items.length === 0 && <p className="px-9 pb-2 text-xs text-muted-foreground">{empty}</p>}
        <ul className="pb-1">
          {items.map((m) => (
            <li key={mrKeyOf(m)}>
              <button
                onClick={() => onSelect(m)}
                className={cn(
                  "flex w-full flex-col gap-1 border-l-2 border-transparent px-3 py-2 pl-[34px] text-left transition-colors hover:bg-muted/60",
                  selectedKey === mrKeyOf(m) && "border-primary bg-muted",
                )}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <ProviderChip provider={m.provider} />
                  <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={m.repository}>
                    {m.repository}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] font-medium text-muted-foreground">{mrRef(m.provider, m.number)}</span>
                  <span className="flex-1" />
                  {m.draft && !m.authorStatus && <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">Draft</span>}
                  {m.myState && m.myState !== "to-review" && <MyStateBadge state={m.myState} compact />}
                  {m.review && <ReviewStatusBadge status={m.review.status} rating={m.review.rating} compact />}
                </div>
                <span className="line-clamp-2 text-[13px] leading-snug">{m.title}</span>
                {m.authorStatus && (
                  <span className="flex min-w-0 items-center gap-1.5">
                    <AuthorStateBadge status={m.authorStatus} />
                    {m.authorStatus.state === "approved" && m.authorStatus.approvedBy.length > 0 && (
                      <span className="min-w-0 truncate text-[11px] text-muted-foreground">by {m.authorStatus.approvedBy.join(", ")}</span>
                    )}
                  </span>
                )}
                <span className="text-[11px] text-muted-foreground">
                  {m.author} · updated {timeAgo(m.updatedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
