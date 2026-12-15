// Pipeline overview views (shared between client and server).
import type { SpecStatus } from "@/lib/specs/types";
import type { ScmKind } from "@/lib/scm/types";
import type { AuthorStatus, MyReviewState, ReviewBadge } from "@/lib/review/types";
import type { WorkspaceId } from "@/lib/workspaces";
import type { TrackerKind } from "@/lib/tickets/types";

/**
 * Stages of a ticket: ticket → specs → implement → review → pull request → done (merged).
 * Feedback on the pull request sends the ticket back to "implement".
 */
export const STAGES = ["ticket", "specs", "implement", "review", "pr", "done"] as const;
export type Stage = (typeof STAGES)[number];

/** Tickets that have been in "Merged" for longer than this are archived (hidden on the board unless asked for). */
export const ARCHIVE_AFTER_DAYS = 7;

/** Done for longer than a week – `updatedAt` is when the ticket last changed, which for a merged ticket is when it was finished. */
export const isArchived = (c: { stage: Stage; updatedAt: string | null }, now = Date.now()) =>
  c.stage === "done" && !!c.updatedAt && now - new Date(c.updatedAt).getTime() > ARCHIVE_AFTER_DAYS * 86_400_000;

export interface OverviewPr {
  provider: ScmKind;
  repository: string;
  number: number;
  url: string;
  /** unknown = the live state could not be loaded. */
  state: "open" | "merged" | "closed" | "unknown";
  draft: boolean;
  /** Open requests: feedback to address, waiting for (re-)review, approved (null: unknown / not open). */
  author: AuthorStatus | null;
  /** Found by the ticket key in its branch name (not opened through SpecHub). */
  linked: boolean;
}

/** A pull/merge request of someone else that waits for my review (shown in the Review column). */
export interface OverviewReviewRequest {
  provider: ScmKind;
  repository: string;
  number: number;
  url: string;
  author: string;
  draft: boolean;
  /** Latest agent review of it, if any. */
  review: ReviewBadge | null;
  /** to-review / updated (new commits since I sent my review) = my turn · waiting / approved = the author's turn. */
  state: MyReviewState;
}

export interface OverviewCard {
  /** `${projectId}:${issueKey}` */
  id: string;
  projectId: string;
  projectName: string;
  issueKey: string;
  summary: string | null;
  jiraStatus: string | null;
  /** Where the card is shown: the manual stage if one is set, else the derived one. */
  stage: Stage;
  /** Where the pipeline / Jira status would put it. */
  derivedStage: Stage;
  /** The ticket was moved by hand (and the derived stage has not changed since). */
  manual: boolean;
  /** Link to the ticket in its tracker (Jira / GitHub). */
  jiraUrl: string | null;
  /** Ticket source of the card's project (set for every card of a project). */
  tracker?: TrackerKind;
  specStatus: SpecStatus | null;
  /** Task progress (tasks.md) summed over the change's repositories; humanOpen = open `[human]` tasks (the developer's part). */
  tasks: { complete: number; total: number; humanOpen: number } | null;
  /** An agent run is active. */
  running: boolean;
  /** Needs the user's attention (failed run, feedback, …). */
  attention: boolean;
  /** Short hint on what happens / what is next. */
  note: string | null;
  prs: OverviewPr[];
  /** Set for pull/merge requests I am asked to review (no ticket / change behind them). */
  reviewRequest: OverviewReviewRequest | null;
  /** A pull/merge request of mine whose branch names no ticket – `issueKey` is its reference (!12 / #12). */
  mrOnly: boolean;
  /** Placed by its Jira status – there are no SpecHub specs for this ticket (yet). */
  fromJira: boolean;
  /** The Jira status could not be synced with the pipeline. */
  jiraProblem: string | null;
  updatedAt: string | null;
}

export interface OverviewProject {
  id: string;
  name: string;
  tracker: TrackerKind;
  /** Jira could not be loaded (cards of tickets that already have specs are still shown). */
  error: string | null;
}

export interface OverviewView {
  workspace: WorkspaceId;
  projects: OverviewProject[];
  cards: OverviewCard[];
  /** Problems that affect the whole board (e.g. PR status could not be loaded). */
  warnings: string[];
  loadedAt: string;
}
