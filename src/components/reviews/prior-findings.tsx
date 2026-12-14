"use client";

import { ArrowRight, ExternalLink, History, Loader2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Markdown } from "@/components/markdown";
import { cn } from "@/lib/utils";
import { PRIOR_OUTCOME_META, PRIOR_OUTCOMES, SEVERITY_META, type PriorFinding, type PriorOutcome, type ReviewView } from "@/lib/review/types";
import type { MergeRequestFile } from "@/lib/scm/types";
import { RatingBadge, SEVERITY_ORDER } from "./review-meta";
import { diffLineAnchorId, revealInDiff } from "./reveal";

const OUTCOME_CLASS: Record<PriorOutcome, string> = {
  resolved: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  open: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  explained: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  obsolete: "bg-muted text-muted-foreground",
};

export function OutcomeBadge({ outcome }: { outcome: PriorOutcome }) {
  const meta = PRIOR_OUTCOME_META[outcome];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", OUTCOME_CLASS[outcome])} title={meta.description}>
      <span aria-hidden>{meta.emoji}</span>
      {meta.label}
    </span>
  );
}

const assessable = (f: PriorFinding) => f.status !== "DISCARDED" && f.severity !== "praise";

/** Follow-up review: development since the previous review and what became of each of its findings. */
export function PriorFindings({ review, onShowPrevious }: { review: ReviewView; onShowPrevious: (id: string) => void }) {
  const inDiff = (f: PriorFinding) => review.files.some((x: MergeRequestFile) => x.path === f.path);
  // Jumps to the finding's line in the diff below (the file when the line is no longer part of the change).
  const jump = (f: PriorFinding) => revealInDiff(diffLineAnchorId(f.path, f.side, f.line), f.path);
  const prev = review.previous;
  if (!prev) return null;
  const running = review.status === "RUNNING";
  const items = review.prior.filter(assessable).sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  const rejected = review.prior.filter((f) => f.status === "DISCARDED");
  const assessed = items.filter((f) => f.outcome);

  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-2.5">
        <History className="size-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold">Since the previous review</h2>
        <span className="flex items-center gap-1.5 text-xs">
          {prev.rating ? <RatingBadge rating={prev.rating} /> : <span className="text-muted-foreground">–</span>}
          <ArrowRight className="size-3 text-muted-foreground" />
          {review.rating ? <RatingBadge rating={review.rating} /> : <span className="text-muted-foreground">{running ? "…" : "–"}</span>}
        </span>
        {prev.headSha && (
          <span className="font-mono text-[11px] text-muted-foreground">
            {prev.headSha.slice(0, 8)} → {review.headSha.slice(0, 8)}
            {prev.headSha === review.headSha ? " (no new commits)" : ""}
          </span>
        )}
        <span className="flex-1" />
        <span className="flex flex-wrap gap-1">
          {PRIOR_OUTCOMES.map((o) => {
            const n = items.filter((f) => f.outcome === o).length;
            return n ? (
              <span key={o} className="text-xs">
                <OutcomeBadge outcome={o} /> <span className="tabular-nums">×{n}</span>
              </span>
            ) : null;
          })}
        </span>
        {prev.startedAt && (
          <Button size="xs" variant="ghost" onClick={() => onShowPrevious(prev.id)}>
            Previous review ({new Date(prev.startedAt).toLocaleDateString()})
          </Button>
        )}
      </div>

      {items.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">The previous review had no findings to re-check.</p>
      ) : (
        <ul className="divide-y">
          {items.map((f) => (
            <li
              key={f.ref}
              className={cn("space-y-1 px-4 py-2.5", inDiff(f) && "cursor-pointer hover:bg-muted/40")}
              title={inDiff(f) ? `Show ${f.path}:${f.line} in the diff` : `${f.path} is no longer part of the change`}
              onClick={(e) => {
                // Links, the replies toggle and the reply texts keep their own behaviour.
                if (!inDiff(f) || (e.target as HTMLElement).closest("a, button, [data-no-jump]")) return;
                jump(f);
              }}
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {f.outcome ? (
                  <OutcomeBadge outcome={f.outcome} />
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    {running ? <Loader2 className="size-3 animate-spin" /> : null}
                    {running ? "Checking…" : "Not assessed"}
                  </span>
                )}
                <span aria-hidden title={SEVERITY_META[f.severity].label}>
                  {SEVERITY_META[f.severity].emoji}
                </span>
                <span className="min-w-0 flex-1 font-medium">
                  {f.title}
                  {f.carried && <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">(open since an earlier review)</span>}
                </span>
                {inDiff(f) ? (
                  <button type="button" onClick={() => jump(f)} className="font-mono text-[11px] text-muted-foreground hover:text-foreground hover:underline">
                    {f.path}:{f.line}
                  </button>
                ) : (
                  <span className="font-mono text-[11px] text-muted-foreground">{f.path}:{f.line}</span>
                )}
                {f.remoteUrl ? (
                  <a href={f.remoteUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground hover:underline">
                    thread <ExternalLink className="size-3" />
                  </a>
                ) : (
                  <span className="text-[11px] text-muted-foreground">not published</span>
                )}
              </div>
              {f.note && <p className="pl-1 text-[13px] text-muted-foreground">{f.note}</p>}
              {f.replies.length > 0 && (
                <Collapsible>
                  <CollapsibleTrigger className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
                    <MessageSquare className="size-3" /> {f.replies.length} repl{f.replies.length === 1 ? "y" : "ies"} on the thread
                    {f.resolvedOnProvider ? " · resolved" : ""}
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-1.5 space-y-1.5" data-no-jump>
                    {f.replies.map((r, i) => (
                      <div key={i} className="rounded-md border-l-2 bg-muted/30 px-2.5 py-1.5 text-xs">
                        <div className="text-[11px] text-muted-foreground">
                          @{r.author} · {r.createdAt.slice(0, 10)}
                        </div>
                        <Markdown className="text-xs">{r.body}</Markdown>
                      </div>
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              )}
            </li>
          ))}
        </ul>
      )}
      {(rejected.length > 0 || (running && items.length > 0)) && (
        <div className="border-t bg-muted/30 px-4 py-2 text-[11px] text-muted-foreground">
          {running && items.length > 0 ? `${assessed.length} of ${items.length} previous findings checked. ` : ""}
          {rejected.length > 0 && `${rejected.length} finding${rejected.length === 1 ? " was" : "s were"} discarded in the previous review – the agent does not raise ${rejected.length === 1 ? "it" : "them"} again.`}
        </div>
      )}
    </section>
  );
}
