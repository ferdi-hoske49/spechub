"use client";

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import useSWR from "swr";
import { toast } from "sonner";
import { Bot, ChevronRight, ClipboardCopy, ExternalLink, GitBranch, GitMerge, Hourglass, Loader2, Play, Send, Square, Terminal, ThumbsUp, TriangleAlert, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Markdown } from "@/components/markdown";
import { AgentActivity } from "@/components/agent-activity/agent-activity";
import { useRunEvents } from "@/hooks/use-run-events";
import { api, fetcher } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import { SCM_LABEL, type ScmKind } from "@/lib/scm/types";
import { followUpBase, SEVERITY_META, type MergeRequestView, type ReviewSummaryView, type ReviewView, type SkillView } from "@/lib/review/types";
import { isOpenFeedback, splitDiscussion, type MergeRequestDiscussionView } from "@/lib/review/discussion";
import { copyFixPrompt, DiscussionSection, ThreadResolverContext, type ThreadResolver } from "./discussion";
import { PriorFindings } from "./prior-findings";
import { revealInDiff } from "./reveal";
import { LocalBranchPanel } from "./local-branch";
import { commentAnchorId, ReviewDiff, type CommentAction, type NewComment } from "./review-diff";
import { AuthorStateBadge, authorStateText, mrRef, MyStateBadge, ProviderChip, ratingClass, ReviewStatusBadge, SEVERITY_ORDER, SeverityBadge, timeAgo, VerdictBadge } from "./review-meta";

interface Props {
  provider: ScmKind;
  repository: string;
  number: number;
  reviewId: string | null;
  onSelectReview: (id: string | null) => void;
  /** Something changed that the inbox shows (review started / finished). */
  onChanged: () => void;
}

export function MrDetails({ provider, repository, number, reviewId, onSelectReview, onChanged }: Props) {
  const url = `/api/reviews/merge-requests/detail?provider=${provider}&repo=${encodeURIComponent(repository)}&number=${number}`;
  const mrQ = useSWR<MergeRequestView>(url, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const view = mrQ.data;
  const currentId = reviewId ?? view?.reviews[0]?.id ?? null;
  const reviewQ = useSWR<ReviewView>(currentId ? `/api/reviews/${currentId}` : null, fetcher, {
    revalidateOnFocus: false,
    refreshInterval: (d) => (d?.status === "RUNNING" ? 2500 : 0),
  });
  const review = reviewQ.data && reviewQ.data.id === currentId ? reviewQ.data : undefined;
  // Comments of colleagues on the PR/MR – loaded separately so a slow or failing request does not block the page.
  const discussionQ = useSWR<MergeRequestDiscussionView>(url.replace("/detail?", "/discussion?"), fetcher, { refreshInterval: 60_000, shouldRetryOnError: false });
  const discussion = { threads: discussionQ.data?.threads ?? [], error: discussionQ.data?.error ?? (discussionQ.error ? (discussionQ.error as Error).message : null), loading: discussionQ.isLoading };
  const running = view?.reviews.some((r) => r.status === "RUNNING") ?? false;
  // The side column's slot for the findings and the local branch, so the main column holds only the summary and the diff.
  const [sideSlot, setSideSlot] = useState<HTMLDivElement | null>(null);
  // Resolve / reopen threads on the PR/MR itself; the list is updated right away and reloaded afterwards.
  const resolver: ThreadResolver = {
    threads: discussion.threads,
    resolve: async (threadId, resolved) => {
      await api("/api/reviews/merge-requests/discussion", { method: "POST", json: { provider, repository, number, threadId, resolved } });
      await discussionQ.mutate((d) => d && { ...d, threads: d.threads.map((t) => (t.id === threadId ? { ...t, resolved } : t)) }, { revalidate: true });
    },
  };

  if (mrQ.error) {
    return (
      <div className="p-6">
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>Could not load the {provider === "gitlab" ? "merge request" : "pull request"}</AlertTitle>
          <AlertDescription>{(mrQ.error as Error).message}</AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!view) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const { mr } = view;
  const kind = provider === "gitlab" ? "merge request" : "pull request";
  // Fixing happens in the local branch (Claude Code with the fix prompt) – only on my own open request, and only while
  // there is something to fix (or local commits still to push). The review agent itself never runs there.
  const fixLocally = (toFix: number) =>
    view.authorStatus && (mr.state === "open" || mr.state === "opened") ? (
      <LocalBranchPanel
        provider={provider}
        repository={repository}
        number={number}
        hasFixes={toFix > 0}
        onPushed={() => {
          void mrQ.mutate();
          onChanged();
        }}
      />
    ) : null;

  return (
    <ThreadResolverContext.Provider value={resolver}>
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-5xl space-y-5 px-6 pt-5 pb-16 2xl:max-w-[1720px]">
        {/* Header */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <ProviderChip provider={provider} />
            <span className="font-mono">{mr.repository}</span>
            <span className="font-mono font-medium">{mrRef(provider, mr.number)}</span>
            {mr.draft && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">Draft</span>}
            {mr.state !== "open" && mr.state !== "opened" && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase">{mr.state}</span>}
          </div>
          <div className="flex items-start gap-3">
            <h1 className="min-w-0 flex-1 text-xl leading-snug font-semibold tracking-tight">{mr.title}</h1>
            {view.ticket && (
              <Button asChild size="sm" variant="outline" title={`Open ${view.ticket.key} in ${view.ticket.source}`}>
                <a href={view.ticket.url} target="_blank" rel="noreferrer">
                  Open {view.ticket.key} in {view.ticket.source} <ExternalLink />
                </a>
              </Button>
            )}
            <Button asChild size="sm" variant="outline">
              <a href={mr.url} target="_blank" rel="noreferrer">
                Open in {SCM_LABEL[provider]} <ExternalLink />
              </a>
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <UserRound className="size-3.5" /> {mr.author}
            </span>
            <span className="flex items-center gap-1 font-mono">
              <GitBranch className="size-3.5" /> {mr.sourceBranch} → {mr.targetBranch}
            </span>
            {mr.reviewers.length > 0 && <span>Reviewers: {mr.reviewers.join(", ")}</span>}
            <span>updated {timeAgo(mr.updatedAt)}</span>
          </div>
          {mr.description.trim() && (
            <Collapsible>
              <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" /> Description
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="mt-2 rounded-lg border bg-muted/20 p-3">
                  <Markdown>{mr.description}</Markdown>
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>

        {/* Wide screens: the review (summary, findings, diff) gets the room, the actions sit in a narrow column next to it. */}
        <div className="grid gap-5 2xl:grid-cols-[minmax(0,1fr)_26rem] 2xl:items-start">
        <aside className="min-w-0 space-y-5 2xl:sticky 2xl:top-0 2xl:col-start-2 2xl:row-start-1 2xl:max-h-[calc(100dvh-5rem)] 2xl:overflow-y-auto">
        <Decision
          provider={provider}
          repository={repository}
          view={view}
          kind={kind}
          onDone={() => {
            void mrQ.mutate();
            onChanged();
          }}
        />

        <AuthorStatusPanel
          provider={provider}
          repository={repository}
          view={view}
          kind={kind}
          onDone={() => {
            void mrQ.mutate();
            onChanged();
          }}
        />

        <AssignAgent
          provider={provider}
          repository={repository}
          number={number}
          kind={kind}
          hasReviews={view.reviews.length > 0}
          lastFinished={followUpBase(view.reviews)}
          running={running}
          onStarted={(id) => {
            onSelectReview(id);
            void mrQ.mutate();
            onChanged();
          }}
        />

        {view.reviews.length > 1 && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">Review</span>
            <Select value={currentId ?? ""} onValueChange={(v) => onSelectReview(v)}>
              <SelectTrigger className="h-7 w-auto min-w-64 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {view.reviews.map((r, i) => (
                  <SelectItem key={r.id} value={r.id} className="text-xs">
                    {new Date(r.startedAt).toLocaleString()} · {r.skill} · {r.status === "SUCCEEDED" ? (r.rating ? `${r.rating}/10` : "done") : r.status.toLowerCase()} · {r.commentCount} comment{r.commentCount === 1 ? "" : "s"}
                    {r.previousReviewId ? " · follow-up" : ""}
                    {i === 0 ? " (latest)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div ref={setSideSlot} className="space-y-5 empty:hidden" />
        </aside>

        <div className="min-w-0 space-y-5 2xl:col-start-1 2xl:row-start-1">
        {currentId && !review && <Skeleton className="h-48 w-full" />}
        {review && (
          <ReviewPanel
            key={review.id}
            review={review}
            mrHeadSha={mr.headSha}
            kind={kind}
            discussion={discussion}
            mrFixPromptUrl={url.replace("/detail?", "/fix-prompt?")}
            fixLocally={fixLocally}
            sideSlot={sideSlot}
            onSelectReview={(id) => onSelectReview(id)}
            onUpdated={() => {
              void reviewQ.mutate();
              void mrQ.mutate();
              void discussionQ.mutate();
              onChanged();
            }}
          />
        )}

        {!currentId && (
          <>
            <DiscussionSection
              threads={discussion.threads}
              files={view.files}
              provider={provider}
              error={discussion.error}
              loading={discussion.loading}
              fixPromptUrl={url.replace("/detail?", "/fix-prompt?")}
            />
            {sideSlot && createPortal(fixLocally(discussion.threads.filter(isOpenFeedback).length), sideSlot)}
            <section className="space-y-2">
              <h2 className="text-sm font-semibold">Changes</h2>
              <ReviewDiff files={view.files} comments={[]} provider={provider} editable={false} busyId={null} onAction={() => {}} threads={discussion.threads} />
            </section>
          </>
        )}
        </div>
        </div>
        </div>
      </div>
    </ThreadResolverContext.Provider>
  );
}

/* ------------------------------------------------------------------ */

/** Approve / merge a request of someone else; shows whether it waits for me or for the author. */
function Decision({ provider, repository, view, kind, onDone }: { provider: ScmKind; repository: string; view: MergeRequestView; kind: string; onDone: () => void }) {
  const { mr, me, myState } = view;
  const [busy, setBusy] = useState<"approve" | "merge" | "reviewed" | null>(null);
  const open = mr.state === "open" || mr.state === "opened";
  const others = !!me && mr.author.toLowerCase() !== me.toLowerCase();
  if (!open || !others) return null;
  const run = async (action: "approve" | "merge" | "reviewed") => {
    if (action === "merge" && !window.confirm(`Merge this ${kind} into ${mr.targetBranch}?`)) return;
    setBusy(action);
    try {
      await api("/api/reviews/merge-requests/action", { method: "POST", json: { provider, repository, number: mr.number, action, headSha: mr.headSha } });
      toast.success(action === "approve" ? "Approved" : action === "merge" ? "Merged" : "Marked as reviewed – it waits for the author now");
    } catch (err) {
      toast.error((err as Error).message, { duration: 10_000 });
    } finally {
      setBusy(null);
      onDone();
    }
  };
  return (
    <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3">
      <MyStateBadge state={myState} />
      <span className="min-w-48 flex-1 text-xs text-muted-foreground">
        {myState === "to-review" && `Review it, send your comments, then approve – or leave it waiting for the author.`}
        {myState === "updated" && `The author pushed new commits since you reviewed it – look at the changes again.`}
        {myState === "waiting" && `Your review is with the author. It comes back here when they push new commits.`}
        {myState === "approved" && `You approved this version.`}
      </span>
      {(myState === "to-review" || myState === "updated") && (
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run("reviewed")} title="Done on your side without sending anything – the request moves to 'waiting for author' until they push again">
          {busy === "reviewed" ? <Loader2 className="animate-spin" /> : <Hourglass />} Mark reviewed
        </Button>
      )}
      <Button size="sm" variant="outline" disabled={busy !== null || myState === "approved"} onClick={() => void run("approve")}>
        {busy === "approve" ? <Loader2 className="animate-spin" /> : <ThumbsUp />} {myState === "approved" ? "Approved" : "Approve"}
      </Button>
      <Button size="sm" disabled={busy !== null || mr.draft} onClick={() => void run("merge")} title={mr.draft ? "Still a draft" : undefined}>
        {busy === "merge" ? <Loader2 className="animate-spin" /> : <GitMerge />} Merge
      </Button>
    </section>
  );
}

/** My own request: what it waits for (my answer to feedback, the reviewers, the merge) – and the merge once it is approved. */
function AuthorStatusPanel({ provider, repository, view, kind, onDone }: { provider: ScmKind; repository: string; view: MergeRequestView; kind: string; onDone: () => void }) {
  const { mr, authorStatus } = view;
  const [merging, setMerging] = useState(false);
  if (!authorStatus) return null;
  const merge = async () => {
    if (!window.confirm(`Merge this ${kind} into ${mr.targetBranch}?`)) return;
    setMerging(true);
    try {
      await api("/api/reviews/merge-requests/action", { method: "POST", json: { provider, repository, number: mr.number, action: "merge", headSha: mr.headSha } });
      toast.success("Merged");
    } catch (err) {
      toast.error((err as Error).message, { duration: 10_000 });
    } finally {
      setMerging(false);
      onDone();
    }
  };
  return (
    <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3">
      <AuthorStateBadge status={authorStatus} />
      <span className="min-w-48 flex-1 text-xs text-muted-foreground">
        {authorStateText(authorStatus)}
        {authorStatus.lastPushAt && <span className="ml-1 opacity-70">Last push {timeAgo(authorStatus.lastPushAt)}.</span>}
      </span>
      {authorStatus.state === "approved" && (
        <Button size="sm" disabled={merging} onClick={() => void merge()}>
          {merging ? <Loader2 className="animate-spin" /> : <GitMerge />} Merge
        </Button>
      )}
    </section>
  );
}

function AssignAgent({
  provider,
  repository,
  number,
  kind,
  hasReviews,
  lastFinished,
  running,
  onStarted,
}: {
  provider: ScmKind;
  repository: string;
  number: number;
  kind: string;
  hasReviews: boolean;
  /** The review a follow-up builds on (latest published one, otherwise the latest finished one). */
  lastFinished: ReviewSummaryView | null;
  running: boolean;
  onStarted: (reviewId: string) => void;
}) {
  const skillsQ = useSWR<{ skills: SkillView[]; defaultSkill: string; model: string }>("/api/reviews/skills", fetcher, { revalidateOnFocus: false });
  const [skill, setSkill] = useState<string | null>(null);
  const [autoPublish, setAutoPublish] = useState(false);
  const [starting, setStarting] = useState(false);
  const [mode, setMode] = useState<"follow-up" | "fresh">("follow-up");
  const followUp = !!lastFinished && mode === "follow-up";
  const skills = skillsQ.data?.skills ?? [];
  const selected = skill ?? skillsQ.data?.defaultSkill ?? null;
  const info = skills.find((s) => s.name === selected);

  const start = async () => {
    setStarting(true);
    try {
      const r = await api<{ reviewId: string }>("/api/reviews", { method: "POST", json: { provider, repository, number, skill: selected, autoPublish, ...(followUp ? { previousReviewId: lastFinished.id } : {}) } });
      toast.success(followUp ? "Follow-up review started…" : "Review agent assigned – reviewing…");
      onStarted(r.reviewId);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setStarting(false);
    }
  };

  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Bot className="size-5" />
        </div>
        <div className="min-w-56 flex-1 space-y-2">
          <div>
            <h2 className="text-sm font-semibold">Review agent</h2>
            <p className="text-xs text-muted-foreground">
              Claude Code ({skillsQ.data?.model ?? "…"}) reviews the change read-only, following the selected skill: inline comments, an executive summary and a rating. Comments stay drafts in
              SpecHub until you publish them{autoPublish ? " – or are published automatically when the review is done" : ""}.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Select value={selected ?? ""} onValueChange={setSkill} disabled={!skills.length}>
              <SelectTrigger className="h-8 w-64 text-sm">
                <SelectValue placeholder={skillsQ.isLoading ? "Loading skills…" : "No skills found"} />
              </SelectTrigger>
              <SelectContent>
                {skills.map((s) => (
                  <SelectItem key={s.name} value={s.name}>
                    <span className="font-mono">{s.name}</span> <span className="text-xs text-muted-foreground">· {s.source}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <Switch size="sm" checked={autoPublish} onCheckedChange={setAutoPublish} />
              Publish to the {kind} when done
            </label>
          </div>
          {info?.description && <p className="line-clamp-2 text-xs text-muted-foreground">{info.description}</p>}
          {lastFinished && (
            <div className="space-y-1.5 border-t pt-2.5">
              <div className="inline-flex rounded-lg border p-0.5 text-xs">
                {(
                  [
                    ["follow-up", "Follow-up review"],
                    ["fresh", "Independent review"],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={cn("rounded-md px-2.5 py-1 transition-colors", mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {followUp
                  ? `Builds on the ${lastFinished.published ? "published " : ""}review from ${new Date(lastFinished.startedAt).toLocaleString()}${lastFinished.rating ? ` (${lastFinished.rating}/10)` : ""}: checks which findings were resolved, reads the replies on the ${kind}, focuses on the commits since then and does not repeat discarded findings.`
                  : "A fresh review without knowledge of earlier reviews – an unbiased second opinion."}
              </p>
            </div>
          )}
        </div>
        <Button onClick={() => void start()} disabled={starting || running || !selected}>
          {starting || running ? <Loader2 className="animate-spin" /> : <Play />}
          {running ? "Review running…" : lastFinished ? (followUp ? "Start follow-up review" : "Start independent review") : hasReviews ? "Review again" : "Assign review agent"}
        </Button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */

function ReviewPanel({
  review,
  mrHeadSha,
  kind,
  discussion,
  mrFixPromptUrl,
  fixLocally,
  sideSlot,
  onSelectReview,
  onUpdated,
}: {
  review: ReviewView;
  mrHeadSha: string;
  kind: string;
  discussion: { threads: MergeRequestDiscussionView["threads"]; error: string | null; loading: boolean };
  /** Fix prompt with the open comments only (while the review is not finished). */
  mrFixPromptUrl: string;
  /** The local branch to fix in, given how much the fix prompt holds. */
  fixLocally: (toFix: number) => ReactNode;
  /** Where the findings and the local branch go: the side column. */
  sideSlot: HTMLElement | null;
  onSelectReview: (id: string) => void;
  onUpdated: () => void;
}) {
  const base = `/api/reviews/${review.id}`;
  const { events } = useRunEvents(base, true, onUpdated);
  const [busy, setBusy] = useState<string | null>(null);
  const running = review.status === "RUNNING";
  const done = review.status === "SUCCEEDED";
  const live = review.comments.filter((c) => c.status !== "DISCARDED");
  const drafts = review.comments.filter((c) => c.status === "DRAFT");
  const outdated = done && review.headSha !== mrHeadSha;
  const fixable = live.filter((c) => c.severity !== "praise").length;
  // Replies to this review's published comments go below them; everything else is a thread of its own.
  const { replies, threads } = splitDiscussion(discussion.threads, review.comments);
  const openFeedback = threads.filter(isOpenFeedback).length;

  const cancel = async () => {
    try {
      await api(`${base}/cancel`, { method: "POST" });
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const publish = async (commentIds?: string[], summary = true) => {
    setBusy(commentIds?.[0] ?? "all");
    try {
      const r = await api<{ published: number; asNote: number; failed: { id: string; error: string }[]; summaryUrl: string | null }>(`${base}/publish`, {
        method: "POST",
        json: { commentIds, summary },
      });
      if (r.failed.length) toast.error(`${r.failed.length} comment${r.failed.length === 1 ? "" : "s"} could not be published: ${r.failed[0].error}`);
      else
        toast.success(
          [r.published ? `${r.published} comment${r.published === 1 ? "" : "s"} published${r.asNote ? ` (${r.asNote} as general note)` : ""}` : null, summary ? "summary posted" : null]
            .filter(Boolean)
            .join(", ") || "Nothing to publish",
        );
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
      onUpdated();
    }
  };

  const addComment = async (c: NewComment): Promise<boolean> => {
    try {
      await api(`${base}/comments`, { method: "POST", json: c });
      onUpdated();
      return true;
    } catch (err) {
      toast.error((err as Error).message);
      return false;
    }
  };

  const onAction = async (a: CommentAction) => {
    if (a.type === "publish") return publish([a.id], false);
    setBusy(a.id);
    try {
      const json = a.type === "edit" ? { body: a.body } : { status: a.type === "discard" ? "DISCARDED" : "DRAFT" };
      await api(`${base}/comments/${a.id}`, { method: "PATCH", json });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
      onUpdated();
    }
  };

  return (
    <div className="space-y-5">
      {/* Status / score */}
      {running && (
        <section className="space-y-2 rounded-xl border p-4">
          <div className="flex items-center gap-2">
            <ReviewStatusBadge status="RUNNING" />
            <span className="flex-1 text-sm">
              Reviewing with skill <span className="font-mono">{review.skill}</span> · {review.comments.length} comment{review.comments.length === 1 ? "" : "s"} so far
            </span>
            <Button size="sm" variant="outline" onClick={() => void cancel()}>
              <Square /> Cancel
            </Button>
          </div>
          <AgentActivity events={events} active />
        </section>
      )}

      {(review.status === "FAILED" || review.status === "CANCELLED") && (
        <Alert variant={review.status === "FAILED" ? "destructive" : "default"}>
          <TriangleAlert />
          <AlertTitle>Review {review.status === "FAILED" ? "failed" : "cancelled"}</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap">{review.error}</AlertDescription>
        </Alert>
      )}

      {done && (
        <section className="rounded-xl border bg-card">
          <div className="flex flex-wrap items-start gap-5 p-4">
            <div className={cn("flex size-20 shrink-0 flex-col items-center justify-center rounded-2xl", review.rating ? ratingClass(review.rating) : "bg-muted text-muted-foreground")}>
              <span className="text-3xl leading-none font-bold tabular-nums">{review.rating ?? "–"}</span>
              <span className="text-[11px] font-medium opacity-80">/ 10</span>
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold">Executive summary</h2>
                {review.verdict && <VerdictBadge verdict={review.verdict} />}
              </div>
              {review.summary ? <Markdown>{review.summary}</Markdown> : <p className="text-sm text-muted-foreground">The agent did not provide a summary.</p>}
              {review.ratingReason && (
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">Rating:</span> {review.ratingReason}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {SEVERITY_ORDER.map((s) => {
                  const n = live.filter((c) => c.severity === s).length;
                  return n ? (
                    <span key={s} className="text-xs">
                      <SeverityBadge severity={s} /> <span className="tabular-nums">×{n}</span>
                    </span>
                  ) : null;
                })}
                {!live.length && <span className="text-xs text-muted-foreground">{review.previous ? "No new findings." : "No findings."}</span>}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-2.5 text-xs">
            <span className="text-muted-foreground">
              Skill <span className="font-mono text-foreground">{review.skill}</span> · {review.model?.replace(/^anthropic\//, "")} · reviewed {review.headSha.slice(0, 8)}{" "}
              {review.finishedAt ? timeAgo(review.finishedAt) : ""}
              {review.costUsd != null ? ` · $${review.costUsd.toFixed(2)}` : ""}
            </span>
            <span className="flex-1" />
            {review.summaryUrl && (
              <a href={review.summaryUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-emerald-700 hover:underline dark:text-emerald-400">
                Summary posted <ExternalLink className="size-3" />
              </a>
            )}
            <Button size="sm" disabled={!!busy || (!drafts.length && !!review.summaryUrl)} onClick={() => void publish(undefined, !review.summaryUrl)}>
              {busy === "all" ? <Loader2 className="animate-spin" /> : <Send />}
              {drafts.length
                ? `Send review: ${drafts.length} comment${drafts.length === 1 ? "" : "s"}${review.summaryUrl ? "" : " + summary"}`
                : review.summaryUrl
                  ? "Everything published"
                  : "Send summary"}
            </Button>
          </div>
          {outdated && (
            <div className="flex items-center gap-2 border-t bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <TriangleAlert className="size-3.5" /> The {kind} has new commits since this review ({review.headSha.slice(0, 8)} → {mrHeadSha.slice(0, 8)}). Comments are anchored to the
              reviewed version – consider reviewing again.
            </div>
          )}
        </section>
      )}

      <PriorFindings review={review} onShowPrevious={onSelectReview} />

      {/* The findings and the local branch to fix them in sit in the side column. */}
      {sideSlot &&
        createPortal(
          <>
            {/* Findings overview */}
            {live.length > 0 && (
              <section className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <h2 className="flex-1 text-sm font-semibold">{review.previous ? "New findings" : "Findings"}</h2>
                  {/* Working on the findings (Claude Code in the local branch) – publishing them is in the summary. */}
                  {done && fixable + openFeedback > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void copyFixPrompt(`${base}/fix-prompt`)}
                      title={`Copy the findings${openFeedback ? " and the open comments of colleagues" : ""} as a prompt for Claude Code`}
                    >
                      <ClipboardCopy /> Copy fix prompt ({fixable + openFeedback})
                    </Button>
                  )}
                </div>
                <ul className="divide-y rounded-lg border text-sm">
                  {[...live]
                    .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))
                    .map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted/50"
                          onClick={() => revealInDiff(commentAnchorId(c.id), c.path)}
                        >
                          <span aria-hidden title={SEVERITY_META[c.severity].label}>
                            {SEVERITY_META[c.severity].emoji}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{c.title}</span>
                          <span className="max-w-[45%] truncate font-mono text-[11px] text-muted-foreground">
                            {c.path}:{c.line}
                          </span>
                          {c.status === "PUBLISHED" && <span className="text-[10px] text-emerald-700 dark:text-emerald-400">published</span>}
                        </button>
                      </li>
                    ))}
                </ul>
              </section>
            )}

            {/* What the fix prompt holds: the findings (once the review is done) and the open comments of colleagues. */}
            {fixLocally((done ? fixable : 0) + openFeedback)}
          </>,
          sideSlot,
        )}

      <DiscussionSection
        threads={threads}
        files={review.files}
        provider={review.provider}
        error={discussion.error}
        loading={discussion.loading}
        // The findings list offers the fix prompt (findings + open comments); without findings it is offered here.
        fixPromptUrl={!done ? mrFixPromptUrl : live.length ? undefined : `${base}/fix-prompt`}
      />

      {review.files.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Changes {done || running ? "with review comments" : threads.length ? "with comments" : ""}</h2>
          <ReviewDiff
            files={review.files}
            comments={review.comments}
            provider={review.provider}
            editable={done}
            busyId={busy}
            onAction={(a) => void onAction(a)}
            onAdd={addComment}
            threads={threads}
            replies={replies}
            anchorThreads={review.headSha === mrHeadSha}
          />
        </section>
      )}

      {!running && events.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />
            <Terminal className="size-3.5" /> Agent log
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2">
            <AgentActivity events={events} active={false} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
