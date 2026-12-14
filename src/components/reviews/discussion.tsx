"use client";

import { createContext, useContext, useState } from "react";
import { toast } from "sonner";
import { Bot, CheckCircle2, ChevronRight, ClipboardCopy, ExternalLink, Loader2, MessagesSquare, RotateCcw, TriangleAlert, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/markdown";
import { api } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import { humanNotes, isOpenFeedback, noteIdOf, shownInDiff, threadAnchorId, type DiscussionNoteView, type DiscussionThreadView } from "@/lib/review/discussion";
import { SCM_LABEL, type MergeRequestFile, type ScmKind } from "@/lib/scm/types";
import { timeAgo } from "./review-meta";
import { revealInDiff } from "./reveal";

/** Loads a fix prompt (findings and/or open comments) and copies it for Claude Code. */
export async function copyFixPrompt(url: string) {
  try {
    const { prompt } = await api<{ prompt: string }>(url);
    await navigator.clipboard.writeText(prompt);
    toast.success("Fix prompt copied – paste it into Claude Code in the repository's branch");
  } catch (err) {
    toast.error((err as Error).message);
  }
}

/** Threads of the PR/MR and how to resolve them there – provided by the page that loads the discussion. */
export interface ThreadResolver {
  threads: DiscussionThreadView[];
  resolve: (threadId: string, resolved: boolean) => Promise<void>;
}
export const ThreadResolverContext = createContext<ThreadResolver | null>(null);

/** The thread a published SpecHub comment started (found by its note id), if the discussion is loaded. */
export function useCommentThread(remoteUrl: string | null): DiscussionThreadView | null {
  const ctx = useContext(ThreadResolverContext);
  const noteId = noteIdOf(remoteUrl);
  if (!ctx || !noteId) return null;
  return ctx.threads.find((t) => t.notes.some((n) => n.id === noteId)) ?? null;
}

/** Resolve / reopen a thread on the PR/MR. Hidden for threads the provider cannot resolve (general comments). */
export function ResolveButton({ thread, provider }: { thread: DiscussionThreadView; provider: ScmKind }) {
  const ctx = useContext(ThreadResolverContext);
  const [busy, setBusy] = useState(false);
  if (!ctx || thread.resolved === null) return null;
  const next = !thread.resolved;
  return (
    <Button
      size="xs"
      variant="ghost"
      className="h-6 shrink-0 px-1.5 text-[11px] font-normal"
      disabled={busy}
      title={next ? `Resolve the thread on ${SCM_LABEL[provider]}` : `Reopen the thread on ${SCM_LABEL[provider]}`}
      onClick={async (e) => {
        e.stopPropagation();
        setBusy(true);
        try {
          await ctx.resolve(thread.id, next);
          toast.success(next ? `Thread resolved on ${SCM_LABEL[provider]}` : `Thread reopened on ${SCM_LABEL[provider]}`);
        } catch (err) {
          toast.error((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="animate-spin" /> : next ? <CheckCircle2 /> : <RotateCcw />}
      {next ? "Resolve" : "Reopen"}
    </Button>
  );
}

/** Comments of a thread, oldest first. */
export function DiscussionNotes({ notes }: { notes: DiscussionNoteView[] }) {
  return (
    <ul className="space-y-2">
      {notes.map((n) => (
        <li key={n.id} className="text-sm">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            {n.spechub ? (
              <span className="inline-flex items-center gap-0.5 font-medium text-foreground">
                <Bot className="size-3" /> SpecHub review agent
              </span>
            ) : (
              <span className="inline-flex items-center gap-0.5 font-medium text-foreground">
                <User className="size-3" /> {n.author || "unknown"}
              </span>
            )}
            {n.mine && !n.spechub && <span className="rounded-full bg-sky-100 px-1.5 py-px text-[10px] font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300">You</span>}
            {n.createdAt && <span title={new Date(n.createdAt).toLocaleString()}>{timeAgo(n.createdAt)}</span>}
            {n.url && (
              <a href={n.url} target="_blank" rel="noreferrer" className="inline-flex items-center hover:text-foreground" title="Open the comment">
                <ExternalLink className="size-3" />
              </a>
            )}
          </div>
          <Markdown className={cn("mt-0.5 text-[13px]", n.spechub && "opacity-70")}>{n.body}</Markdown>
        </li>
      ))}
    </ul>
  );
}

/** A discussion thread on the PR/MR: inline (on a diff line) or a general comment. Resolved threads start collapsed. */
export function ThreadCard({ thread: t, provider, showLocation }: { thread: DiscussionThreadView; provider: ScmKind; showLocation: boolean }) {
  const [open, setOpen] = useState(t.resolved !== true);
  const people = [...new Set(humanNotes(t).map((n) => (n.mine ? "you" : n.author)))];
  return (
    <div id={threadAnchorId(t.id)} className={cn("scroll-mt-24 rounded-md border border-l-4 border-l-violet-400 bg-card p-2.5 text-sm shadow-xs dark:border-l-violet-600", t.resolved && "opacity-70")}>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left">
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
          <MessagesSquare className="size-3.5 text-violet-600 dark:text-violet-400" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">
            {people.join(", ")} · {t.notes.length} comment{t.notes.length === 1 ? "" : "s"} on {SCM_LABEL[provider]}
          </span>
          {showLocation && t.path && (
            <span className="max-w-[45%] truncate font-mono text-[11px] text-muted-foreground" title={t.path}>
              {t.path.split("/").pop()}
              {t.line ? `:${t.line}` : ""}
              {t.side === "old" ? " (old)" : ""}
            </span>
          )}
          {t.outdated && <span className="rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">outdated</span>}
          {t.resolved && (
            <span className="inline-flex items-center gap-0.5 text-[11px] text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-3" /> Resolved
            </span>
          )}
        </button>
        <ResolveButton thread={t} provider={provider} />
      </div>
      {open && (
        <div className="mt-2 pl-5">
          <DiscussionNotes notes={t.notes} />
        </div>
      )}
    </div>
  );
}

/**
 * What colleagues wrote on the PR/MR: general comments, and inline threads that are not in the diff below.
 * Inline threads on files of the diff are shown there – listed here to jump to them.
 */
export function DiscussionSection({
  threads,
  files,
  provider,
  error,
  loading,
  fixPromptUrl,
}: {
  threads: DiscussionThreadView[];
  files: MergeRequestFile[];
  provider: ScmKind;
  error: string | null;
  loading: boolean;
  /** Offer "Copy fix prompt" for the open comments here (when the review panel does not offer it). */
  fixPromptUrl?: string;
}) {
  if (loading && !threads.length) return null;
  if (!threads.length && !error) return null;
  const general = threads.filter((t) => t.path === null);
  const inDiff = threads.filter((t) => shownInDiff(t, files));
  const elsewhere = threads.filter((t) => t.path !== null && !shownInDiff(t, files));
  const open = threads.filter((t) => t.resolved !== true).length;
  const feedback = threads.filter(isOpenFeedback).length;
  return (
    <section className="space-y-2">
      <h2 className="flex items-center gap-1.5 text-sm font-semibold">
        <MessagesSquare className="size-4 text-violet-600 dark:text-violet-400" /> Discussion on {SCM_LABEL[provider]}
        {threads.length > 0 && (
          <span className="text-xs font-normal text-muted-foreground">
            · {threads.length} thread{threads.length === 1 ? "" : "s"}
            {open !== threads.length ? `, ${open} open` : ""}
          </span>
        )}
        <span className="flex-1" />
        {fixPromptUrl && feedback > 0 && (
          <Button size="sm" variant="outline" className="font-normal" onClick={() => void copyFixPrompt(fixPromptUrl)} title="Copy the open comments as a prompt for Claude Code">
            <ClipboardCopy /> Copy fix prompt ({feedback})
          </Button>
        )}
      </h2>
      {error && (
        <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
          <TriangleAlert className="size-3.5" /> The comments could not be loaded: {error}
        </p>
      )}
      {inDiff.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {inDiff.map((t) => {
            const first = humanNotes(t)[0] ?? t.notes[0];
            return (
              <li key={t.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted/50"
                  onClick={() => revealInDiff(threadAnchorId(t.id), t.path)}
                >
                  <MessagesSquare className="size-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
                  <span className="shrink-0 text-xs font-medium">{first.mine ? "You" : first.author}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{first.body.replace(/\s+/g, " ").slice(0, 160)}</span>
                  {t.notes.length > 1 && <span className="text-[11px] text-muted-foreground">+{t.notes.length - 1}</span>}
                  {t.resolved && <CheckCircle2 className="size-3.5 text-emerald-600" />}
                  <span className="max-w-[35%] truncate font-mono text-[11px] text-muted-foreground">
                    {t.path}
                    {t.line ? `:${t.line}` : ""}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {[...general, ...elsewhere].map((t) => (
        <ThreadCard key={t.id} thread={t} provider={provider} showLocation />
      ))}
    </section>
  );
}
