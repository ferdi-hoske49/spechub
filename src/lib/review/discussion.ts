// Discussion on a pull/merge request (comments of colleagues) – shared between client and server.
import type { MergeRequestFile } from "@/lib/scm/types";
import type { ReviewCommentView } from "./types";

/** Comments SpecHub posted itself (findings, summary notes) – recognised by the footer. */
export const SPECHUB_MARK = /SpecHub review agent|SpecHub code review|via SpecHub/;

/** Provider comment id from a comment URL (as SpecHub stores it when publishing). */
export const noteIdOf = (url: string | null) => url?.match(/(?:#note_|#discussion_r|#issuecomment-)(\d+)$/)?.[1] ?? null;

export interface DiscussionNoteView {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  url: string | null;
  /** Posted by SpecHub (a finding or the summary of a review). */
  spechub: boolean;
  /** Written by the account of the configured token. */
  mine: boolean;
}

export interface DiscussionThreadView {
  id: string;
  /** null = general comment on the pull/merge request. */
  path: string | null;
  line: number | null;
  side: "new" | "old";
  /** The thread refers to an older version of the change – it cannot be placed on a line of the current diff. */
  outdated: boolean;
  resolved: boolean | null;
  /** Oldest first. */
  notes: DiscussionNoteView[];
}

export interface MergeRequestDiscussionView {
  threads: DiscussionThreadView[];
  /** The discussion could not be loaded (the rest of the page still works). */
  error: string | null;
}

/** Notes of a thread that are not from SpecHub. */
export const humanNotes = (t: DiscussionThreadView) => t.notes.filter((n) => !n.spechub);

/**
 * Splits the discussion for display next to a review:
 * - `replies`: threads started by a published comment of this review – their other notes are shown below that comment,
 * - `threads`: everything else with at least one human note (SpecHub's own summary notes and unanswered findings drop out).
 */
export function splitDiscussion(threads: DiscussionThreadView[], comments: Pick<ReviewCommentView, "id" | "remoteUrl">[]) {
  const commentOfNote = new Map<string, string>();
  for (const c of comments) {
    const id = noteIdOf(c.remoteUrl);
    if (id) commentOfNote.set(id, c.id);
  }
  const replies = new Map<string, DiscussionNoteView[]>();
  const rest: DiscussionThreadView[] = [];
  for (const t of threads) {
    const own = t.notes.find((n) => commentOfNote.has(n.id));
    if (own) {
      const others = t.notes.filter((n) => n.id !== own.id && !n.spechub);
      if (others.length) replies.set(commentOfNote.get(own.id)!, others);
    } else if (humanNotes(t).length) {
      rest.push(t);
    }
  }
  return { replies, threads: rest };
}

/** Feedback still to act on: unresolved threads with a comment of someone else (not SpecHub, not me). */
export const isOpenFeedback = (t: DiscussionThreadView) => t.resolved !== true && t.notes.some((n) => !n.spechub && !n.mine);

/** Whether a thread is shown inside the diff of `files` (otherwise it belongs in the discussion list). */
export const shownInDiff = (t: DiscussionThreadView, files: MergeRequestFile[]) => t.path !== null && files.some((f) => f.path === t.path);

export const threadAnchorId = (id: string) => `review-thread-${id}`;
