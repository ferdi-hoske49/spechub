"use client";

import { Ban, CheckCircle2, CircleAlert, Eye, Hourglass, Loader2, MessageSquareWarning, PencilLine, RefreshCcw, ThumbsUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { SEVERITY_META, VERDICT_LABEL, type AuthorState, type AuthorStatus, type MyReviewState, type ReviewStatus, type Severity, type Verdict } from "@/lib/review/types";
import { SCM_LABEL, type ScmKind } from "@/lib/scm/types";

export const SEVERITY_CLASS: Record<Severity, { badge: string; border: string }> = {
  blocker: { badge: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300", border: "border-l-red-500" },
  major: { badge: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300", border: "border-l-orange-500" },
  minor: { badge: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300", border: "border-l-amber-400" },
  nit: { badge: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300", border: "border-l-sky-400" },
  praise: { badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300", border: "border-l-emerald-500" },
  question: { badge: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300", border: "border-l-violet-500" },
};

/** Order for lists: most severe first. */
export const SEVERITY_ORDER: Severity[] = ["blocker", "major", "question", "minor", "nit", "praise"];

export function SeverityBadge({ severity, className }: { severity: Severity; className?: string }) {
  const meta = SEVERITY_META[severity];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", SEVERITY_CLASS[severity].badge, className)}>
      <span aria-hidden>{meta.emoji}</span>
      {meta.label}
    </span>
  );
}

export function ratingClass(rating: number) {
  if (rating >= 8) return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300";
  if (rating >= 5) return "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300";
  return "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300";
}

export function RatingBadge({ rating, className }: { rating: number; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums", ratingClass(rating), className)} title={`Agent rating ${rating}/10`}>
      {rating}/10
    </span>
  );
}

const VERDICT_CLASS: Record<Verdict, string> = {
  APPROVE: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  APPROVE_WITH_COMMENTS: "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300",
  CHANGES_REQUESTED: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  NEEDS_HUMAN_REVIEW: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300",
};

export function VerdictBadge({ verdict, className }: { verdict: Verdict; className?: string }) {
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium", VERDICT_CLASS[verdict], className)}>{VERDICT_LABEL[verdict]}</span>;
}

export function ReviewStatusBadge({ status, rating, compact }: { status: ReviewStatus; rating?: number | null; compact?: boolean }) {
  if (status === "SUCCEEDED") {
    return rating ? (
      <RatingBadge rating={rating} />
    ) : (
      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
        <CheckCircle2 className="size-3" />
        {!compact && "Reviewed"}
      </span>
    );
  }
  const meta = {
    RUNNING: { icon: Loader2, label: "Reviewing", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
    FAILED: { icon: CircleAlert, label: "Review failed", cls: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300" },
    CANCELLED: { icon: Ban, label: "Cancelled", cls: "bg-muted text-muted-foreground" },
  }[status];
  const Icon = meta.icon;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium", meta.cls)} title={meta.label}>
      <Icon className={cn("size-3", status === "RUNNING" && "animate-spin")} />
      {!compact && meta.label}
    </span>
  );
}

export function ProviderChip({ provider }: { provider: ScmKind }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded px-1 py-px text-[9px] font-semibold tracking-wide uppercase",
        provider === "gitlab" ? "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300" : "bg-zinc-200 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200",
      )}
    >
      {SCM_LABEL[provider]}
    </span>
  );
}

export const mrRef = (provider: ScmKind, number: number) => (provider === "gitlab" ? `!${number}` : `#${number}`);

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}

const MY_STATE = {
  "to-review": { label: "To review", icon: Eye, cls: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" },
  updated: { label: "Updated – review again", icon: RefreshCcw, cls: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
  waiting: { label: "Waiting for author", icon: Hourglass, cls: "bg-muted text-muted-foreground" },
  approved: { label: "Approved", icon: ThumbsUp, cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
} as const;

/** Where a request of someone else stands for me (my turn / the author's turn). */
export function MyStateBadge({ state, compact }: { state: MyReviewState; compact?: boolean }) {
  const m = MY_STATE[state];
  const Icon = m.icon;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium", m.cls)} title={m.label}>
      <Icon className="size-3" />
      {!compact && m.label}
    </span>
  );
}

export const AUTHOR_STATE: Record<AuthorState, { label: string; icon: typeof Eye; cls: string }> = {
  draft: { label: "Draft", icon: PencilLine, cls: "bg-muted text-muted-foreground" },
  waiting: { label: "Waiting for review", icon: Hourglass, cls: "bg-muted text-muted-foreground" },
  feedback: { label: "Feedback to address", icon: MessageSquareWarning, cls: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300" },
  "re-review": { label: "Waiting for re-review", icon: RefreshCcw, cls: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" },
  approved: { label: "Approved", icon: ThumbsUp, cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
};

/** Where a request of mine stands (my turn / the reviewers' turn / ready to merge). */
export function AuthorStateBadge({ status, compact }: { status: AuthorStatus; compact?: boolean }) {
  const m = AUTHOR_STATE[status.state];
  const Icon = m.icon;
  const count = status.state === "feedback" && status.openThreads > 0 ? status.openThreads : null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium", m.cls)} title={authorStateText(status)}>
      <Icon className="size-3" />
      {!compact && m.label}
      {count !== null && <span className="tabular-nums">{compact ? count : `· ${count}`}</span>}
    </span>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One sentence on what the request waits for. */
export function authorStateText(s: AuthorStatus): string {
  const stillOpen = s.openThreads ? ` ${plural(s.openThreads, "thread")} still open.` : "";
  switch (s.state) {
    case "draft":
      return "Still a draft – mark it ready when your colleagues should review it.";
    case "waiting":
      return "Nobody has reviewed it yet.";
    case "feedback": {
      const what = [s.openThreads ? plural(s.openThreads, "open comment") : "", s.changesRequestedBy.length ? `changes requested by ${s.changesRequestedBy.join(", ")}` : ""].filter(Boolean).join(" · ");
      return `${what ? what[0].toUpperCase() + what.slice(1) : "Open feedback"} – address it and push, or answer in the threads.`;
    }
    case "re-review":
      return `${s.pushedAfterFeedback ? "You pushed changes after the feedback" : "You answered the feedback"} – waiting for the reviewers to look again.${stillOpen}`;
    case "approved":
      return `Approved${s.approvedBy.length ? ` by ${s.approvedBy.join(", ")}` : ""} – ready to merge.`;
  }
}
