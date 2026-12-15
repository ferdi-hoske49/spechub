// Code review views shared between client and server (types and constants only).
import type { MergeRequestDetail, MergeRequestFile, MergeRequestSummary, ScmKind } from "@/lib/scm/types";

export const SEVERITIES = ["blocker", "major", "minor", "nit", "praise", "question"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const SEVERITY_META: Record<Severity, { label: string; emoji: string; blocking: boolean }> = {
  blocker: { label: "Blocker", emoji: "🔴", blocking: true },
  major: { label: "Major", emoji: "🟠", blocking: true },
  minor: { label: "Minor", emoji: "🟡", blocking: false },
  nit: { label: "Nit", emoji: "🔵", blocking: false },
  praise: { label: "Praise", emoji: "🟢", blocking: false },
  question: { label: "Needs human review", emoji: "🟣", blocking: true },
};

export const VERDICTS = ["APPROVE", "APPROVE_WITH_COMMENTS", "CHANGES_REQUESTED", "NEEDS_HUMAN_REVIEW"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const VERDICT_LABEL: Record<Verdict, string> = {
  APPROVE: "Approve",
  APPROVE_WITH_COMMENTS: "Approve with comments",
  CHANGES_REQUESTED: "Changes requested",
  NEEDS_HUMAN_REVIEW: "Needs human review",
};

export type ReviewStatus = "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
export type CommentStatus = "DRAFT" | "PUBLISHED" | "DISCARDED";

/** Follow-up reviews: what became of a finding of the previous review. */
export const PRIOR_OUTCOMES = ["resolved", "open", "explained", "obsolete"] as const;
export type PriorOutcome = (typeof PRIOR_OUTCOMES)[number];

export const PRIOR_OUTCOME_META: Record<PriorOutcome, { label: string; emoji: string; description: string }> = {
  resolved: { label: "Resolved", emoji: "✅", description: "fixed by the new commits" },
  open: { label: "Still open", emoji: "🔁", description: "the problem is still in the code" },
  explained: { label: "Explained", emoji: "💬", description: "the author's reply justifies the code" },
  obsolete: { label: "No longer applies", emoji: "⚪", description: "the code was removed or changed so the finding no longer fits" },
};

export interface PriorReply {
  author: string;
  body: string;
  createdAt: string;
}

/** A finding of the previous review as given to the follow-up agent, with the agent's assessment. */
export interface PriorFinding {
  /** Short id used by the agent: F1, F2, … */
  ref: string;
  commentId: string;
  severity: Severity;
  title: string;
  body: string;
  path: string;
  line: number;
  side: "new" | "old";
  /** Status in the previous review: DISCARDED = rejected by the human reviewer. */
  status: CommentStatus;
  remoteUrl: string | null;
  /** GitLab thread resolved on the merge request (null: unknown / GitHub / not published). */
  resolvedOnProvider: boolean | null;
  /** Replies on the PR/MR thread of the published comment (from humans). */
  replies: PriorReply[];
  outcome: PriorOutcome | null;
  note: string | null;
  /** Still open in an earlier follow-up – carried over from a review before the previous one. */
  carried?: boolean;
}

export interface PreviousReviewInfo {
  id: string;
  rating: number | null;
  verdict: Verdict | null;
  headSha: string | null;
  startedAt: string | null;
}

/** Latest review of a PR/MR, shown in the list. */
export interface ReviewBadge {
  id: string;
  status: ReviewStatus;
  rating: number | null;
  verdict: Verdict | null;
  headSha: string;
  startedAt: string;
}

/**
 * Where a request of someone else stands for me: to-review = nothing sent yet · waiting = I sent comments, the author has not pushed since ·
 * updated = new commits since I sent my review (review again) · approved = I approved this head.
 */
export type MyReviewState = "to-review" | "waiting" | "updated" | "approved";

/**
 * Where a request of mine stands: draft · waiting = nobody reviewed it yet · feedback = open comments / requested changes I have
 * not reacted to · re-review = I pushed or answered since the feedback, it waits for the reviewers again · approved = approved
 * (after my last push) and nothing open – ready to merge.
 */
export type AuthorState = "draft" | "waiting" | "feedback" | "re-review" | "approved";

export interface AuthorStatus {
  state: AuthorState;
  /** Threads whose last word is from someone else and that are not resolved. */
  openThreads: number;
  /** Reviewers whose approval is still valid (given after the last push). */
  approvedBy: string[];
  /** Reviewers who requested changes and whose request still stands. */
  changesRequestedBy: string[];
  /** New commits were pushed after the latest open feedback (vs. only answered in the threads). */
  pushedAfterFeedback: boolean;
  lastPushAt: string | null;
}

export interface MergeRequestListItem extends MergeRequestSummary {
  review: ReviewBadge | null;
  /** Review requests only. */
  myState?: MyReviewState;
  /** My own requests only (null: could not be determined). */
  authorStatus?: AuthorStatus | null;
}

export interface ProviderState {
  provider: ScmKind;
  configured: boolean;
  /** Error while listing (e.g. missing permission) – the other provider is still shown. */
  error: string | null;
}

export interface MergeRequestInbox {
  providers: ProviderState[];
  authored: MergeRequestListItem[];
  reviewRequested: MergeRequestListItem[];
  loadedAt: string;
}

export interface SkillView {
  name: string;
  description: string;
  /** "bundled" = shipped with SpecHub · otherwise the directory it was found in. */
  source: string;
}

export interface ReviewSummaryView extends ReviewBadge {
  previousReviewId: string | null;
  skill: string;
  model: string | null;
  finishedAt: string | null;
  commentCount: number;
  /** Comments or the summary of this review reached the PR/MR – the author has seen it. */
  published: boolean;
}

/**
 * The review a follow-up builds on: the latest finished review that reached the PR/MR (what the author saw and
 * reacted to), otherwise the latest finished one. An unpublished re-run of the same head must not hide the commits
 * pushed in response to the published review. `reviews` are sorted newest first.
 */
export function followUpBase<R extends { status: string; published: boolean }>(reviews: R[]): R | null {
  const finished = reviews.filter((r) => r.status === "SUCCEEDED");
  return finished.find((r) => r.published) ?? finished[0] ?? null;
}

export interface MergeRequestView {
  mr: MergeRequestDetail;
  /** My login at the provider (null if unknown) – approve / merge are for requests of others. */
  me: string | null;
  myState: MyReviewState;
  /** Set when the request is mine. */
  authorStatus: AuthorStatus | null;
  /** The ticket named in the branch (or title), linked through the owning project's ticket source (Jira / GitHub). */
  ticket: { key: string; url: string; source: string } | null;
  files: MergeRequestFile[];
  reviews: ReviewSummaryView[];
}

export interface ReviewCommentView {
  id: string;
  path: string;
  oldPath: string | null;
  line: number;
  startLine: number | null;
  side: "new" | "old";
  severity: Severity;
  title: string;
  body: string;
  suggestion: string | null;
  status: CommentStatus;
  /** agent = written by the review agent · manual = added by the human reviewer. */
  source: "agent" | "manual";
  remoteUrl: string | null;
  publishError: string | null;
  publishedAt: string | null;
}

export interface ReviewView {
  id: string;
  provider: ScmKind;
  repository: string;
  number: number;
  title: string;
  url: string;
  author: string | null;
  sourceBranch: string;
  targetBranch: string;
  headSha: string;
  baseSha: string;
  skill: string;
  model: string | null;
  autoPublish: boolean;
  status: ReviewStatus;
  /** true while the agent session is running in this server process. */
  active: boolean;
  summary: string | null;
  rating: number | null;
  verdict: Verdict | null;
  ratingReason: string | null;
  error: string | null;
  costUsd: number | null;
  summaryUrl: string | null;
  summaryPublishedAt: string | null;
  startedAt: string;
  finishedAt: string | null;
  /** Diff at review time. */
  files: MergeRequestFile[];
  comments: ReviewCommentView[];
  /** Follow-up review: the review it builds on and the assessment of its findings. */
  previous: PreviousReviewInfo | null;
  prior: PriorFinding[];
}

export function isSeverity(v: unknown): v is Severity {
  return typeof v === "string" && (SEVERITIES as readonly string[]).includes(v);
}

export function isPriorOutcome(v: unknown): v is PriorOutcome {
  return typeof v === "string" && (PRIOR_OUTCOMES as readonly string[]).includes(v);
}

export function isVerdict(v: unknown): v is Verdict {
  return typeof v === "string" && (VERDICTS as readonly string[]).includes(v);
}
