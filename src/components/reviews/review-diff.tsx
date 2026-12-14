"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronRight, ChevronsDownUp, ChevronsUpDown, ExternalLink, FileCode2, Loader2, MessageSquarePlus, MessagesSquare, Pencil, RotateCcw, Send, Trash2, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Markdown } from "@/components/markdown";
import { cn } from "@/lib/utils";
import { parsePatch, type PatchLine } from "@/lib/review/diff";
import type { DiscussionNoteView, DiscussionThreadView } from "@/lib/review/discussion";
import { SEVERITY_META, SEVERITIES, type ReviewCommentView, type Severity } from "@/lib/review/types";
import type { MergeRequestFile, ScmKind } from "@/lib/scm/types";
import { SCM_LABEL } from "@/lib/scm/types";
import { DiscussionNotes, ResolveButton, ThreadCard, useCommentThread } from "./discussion";
import { diffFileAnchorId, diffLineAnchorId, REVEAL_EVENT, scrollToAndFlash, type RevealDetail } from "./reveal";
import { SEVERITY_CLASS, SEVERITY_ORDER, SeverityBadge } from "./review-meta";

export type CommentAction = { type: "publish" | "discard" | "restore"; id: string } | { type: "edit"; id: string; body: string };

const STATUS_CLASS: Record<MergeRequestFile["status"], string> = {
  added: "text-emerald-700 dark:text-emerald-400",
  deleted: "text-red-600 line-through",
  renamed: "text-blue-700 dark:text-blue-400",
  modified: "",
};

/** A comment the human reviewer writes on a diff line. */
export interface NewComment {
  path: string;
  line: number;
  side: "new" | "old";
  severity: Severity;
  title: string;
  body: string;
}

export const commentAnchorId = (id: string) => `review-comment-${id}`;


function isAnchoredAt(c: { side: "new" | "old"; line: number | null }, l: PatchLine) {
  return c.side === "old" ? l.type === "del" && l.oldLine === c.line : l.type !== "del" && l.newLine === c.line;
}

/** Changed files with their diff; review comments are shown below the line they are anchored to. */
export function ReviewDiff({
  files,
  comments,
  provider,
  editable,
  busyId,
  onAction,
  onAdd,
  threads = [],
  replies,
  anchorThreads = true,
}: {
  files: MergeRequestFile[];
  comments: ReviewCommentView[];
  provider: ScmKind;
  /** Comments can be published / discarded / edited / added (finished review). */
  editable: boolean;
  busyId: string | null;
  onAction: (a: CommentAction) => void;
  /** Adds a comment written by hand; resolves to true when it was saved. */
  onAdd?: (c: NewComment) => Promise<boolean>;
  /** Discussion threads on the PR/MR (colleagues' comments) – shown at their line, or at the top of the file. */
  threads?: DiscussionThreadView[];
  /** Replies on the PR/MR to published comments, by comment id. */
  replies?: Map<string, DiscussionNoteView[]>;
  /** The diff is the current version of the PR/MR, so thread line numbers match it. */
  anchorThreads?: boolean;
}) {
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  // Files opened / closed by hand; the others follow the default (few files, or the file carries comments).
  const [openByPath, setOpenByPath] = useState<Record<string, boolean>>({});
  const isOpen = (f: MergeRequestFile) =>
    openByPath[f.path] ?? (files.length <= 6 || comments.some((c) => c.path === f.path) || threads.some((t) => t.path === f.path));
  const allOpen = files.every(isOpen);
  const setAll = (open: boolean) => setOpenByPath(Object.fromEntries(files.map((f) => [f.path, open])));
  useEffect(() => {
    const onReveal = (e: Event) => {
      const { anchorId, path } = (e as CustomEvent<RevealDetail>).detail;
      if (!files.some((f) => f.path === path)) return;
      setOpenByPath((s) => ({ ...s, [path]: true }));
      requestAnimationFrame(() => {
        const el = document.getElementById(anchorId) ?? document.getElementById(diffFileAnchorId(path));
        if (el) scrollToAndFlash(el);
      });
    };
    window.addEventListener(REVEAL_EVENT, onReveal);
    return () => window.removeEventListener(REVEAL_EVENT, onReveal);
  }, [files]);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <FileCode2 className="size-3.5 text-muted-foreground" /> {files.length} file{files.length === 1 ? "" : "s"} changed
        <span className="text-emerald-700 dark:text-emerald-400">+{additions}</span>
        <span className="text-red-600">−{deletions}</span>
        <span className="flex-1" />
        {files.length > 1 && (
          <Button size="xs" variant="ghost" onClick={() => setAll(!allOpen)} title={allOpen ? "Collapse every file" : "Expand every file"}>
            {allOpen ? <ChevronsDownUp /> : <ChevronsUpDown />} {allOpen ? "Collapse all" : "Expand all"}
          </Button>
        )}
      </div>
      {files.map((f) => (
        <FileBlock
          key={f.path}
          file={f}
          comments={comments.filter((c) => c.path === f.path)}
          threads={threads.filter((t) => t.path === f.path)}
          replies={replies}
          anchorThreads={anchorThreads}
          open={isOpen(f)}
          onToggle={() => setOpenByPath((s) => ({ ...s, [f.path]: !isOpen(f) }))}
          provider={provider}
          editable={editable}
          busyId={busyId}
          onAction={onAction}
          onAdd={onAdd}
        />
      ))}
    </div>
  );
}

function FileBlock({
  file,
  comments,
  open,
  onToggle,
  provider,
  editable,
  busyId,
  onAction,
  onAdd,
  threads,
  replies,
  anchorThreads,
}: {
  file: MergeRequestFile;
  comments: ReviewCommentView[];
  threads: DiscussionThreadView[];
  replies?: Map<string, DiscussionNoteView[]>;
  anchorThreads: boolean;
  open: boolean;
  onToggle: () => void;
  provider: ScmKind;
  editable: boolean;
  busyId: string | null;
  onAction: (a: CommentAction) => void;
  onAdd?: (c: NewComment) => Promise<boolean>;
}) {
  // Comments sit in table rows as wide as the longest code line; they are pinned to the visible width instead (--diff-w).
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => el.style.setProperty("--diff-w", `${el.clientWidth}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, file.patch]);
  // Line the "add comment" form is open on, e.g. "new:42" / "old:17".
  const [composing, setComposing] = useState<string | null>(null);
  const lines = useMemo(() => parsePatch(file.patch), [file.patch]);
  const unanchored = comments.filter((c) => !lines.some((l) => isAnchoredAt(c, l)));
  const placeable = (t: DiscussionThreadView) => anchorThreads && !t.outdated && t.line !== null;
  const looseThreads = threads.filter((t) => !placeable(t) || !lines.some((l) => isAnchoredAt(t, l)));
  const worst = SEVERITY_ORDER.find((s) => comments.some((c) => c.severity === s && c.status !== "DISCARDED"));
  const live = comments.filter((c) => c.status !== "DISCARDED").length;
  const card = (c: ReviewCommentView) => (
    <CommentCard key={c.id} comment={c} replies={replies?.get(c.id) ?? []} provider={provider} editable={editable} busy={busyId === c.id} onAction={onAction} />
  );
  const thread = (t: DiscussionThreadView) => <ThreadCard key={t.id} thread={t} provider={provider} showLocation={!placeable(t)} />;

  return (
    <div id={diffFileAnchorId(file.path)} className="scroll-mt-24 overflow-hidden rounded-lg border">
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-2 bg-muted/40 px-3 py-1.5 text-left text-xs hover:bg-muted">
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className={cn("min-w-0 flex-1 truncate font-mono", STATUS_CLASS[file.status])} title={file.path}>
          {file.status === "renamed" ? `${file.oldPath} → ${file.path}` : file.path}
        </span>
        {live > 0 && worst && <span className={cn("rounded-full px-1.5 text-[10px] font-medium", SEVERITY_CLASS[worst].badge)}>{live} comment{live === 1 ? "" : "s"}</span>}
        {threads.length > 0 && (
          <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-1.5 text-[10px] font-medium text-violet-800 dark:bg-violet-950 dark:text-violet-300" title="Discussion threads on the PR/MR">
            <MessagesSquare className="size-3" /> {threads.length}
          </span>
        )}
        <span className="text-emerald-700 dark:text-emerald-400">+{file.additions}</span>
        <span className="text-red-600">−{file.deletions}</span>
      </button>
      {open && (
        <div>
          {(unanchored.length > 0 || looseThreads.length > 0) && (
            <div className="space-y-2 border-b p-2">
              {unanchored.map(card)}
              {looseThreads.map(thread)}
            </div>
          )}
          {file.patch === null ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">Diff not available (binary file or too large).</p>
          ) : (
            <div ref={scroller} className="overflow-x-auto">
              <table className="w-full border-collapse font-mono text-[11px] leading-relaxed">
                <tbody>
                  {lines.map((l, i) => {
                    const here = comments.filter((c) => isAnchoredAt(c, l));
                    const threadsHere = threads.filter((t) => placeable(t) && isAnchoredAt(t, l));
                    const side = l.type === "del" ? "old" : "new";
                    const lineNo = side === "old" ? l.oldLine : l.newLine;
                    const key = lineNo !== null && l.type !== "hunk" && l.type !== "meta" ? `${side}:${lineNo}` : null;
                    return (
                      <Fragment key={i}>
                        <tr
                          id={key ? diffLineAnchorId(file.path, side, lineNo!) : undefined}
                          className={cn(
                            l.type === "add" && "bg-emerald-100/70 text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-100",
                            l.type === "del" && "bg-red-100/70 text-red-950 dark:bg-red-950/60 dark:text-red-100",
                            (l.type === "hunk" || l.type === "meta") && "bg-muted/60 text-muted-foreground",
                          )}
                        >
                          <td className="w-10 border-r px-1.5 text-right text-muted-foreground/70 select-none">{l.oldLine ?? ""}</td>
                          <td className="group/ln relative w-10 border-r px-1.5 text-right text-muted-foreground/70 select-none">
                            {l.newLine ?? ""}
                            {editable && onAdd && key && (
                              <button
                                type="button"
                                title="Add a comment on this line"
                                onClick={() => setComposing(composing === key ? null : key)}
                                className="absolute inset-y-0 left-0 flex w-4 items-center justify-center rounded-sm bg-sky-600 text-white opacity-0 group-hover/ln:opacity-100 focus-visible:opacity-100"
                              >
                                <MessageSquarePlus className="size-3" />
                              </button>
                            )}
                          </td>
                          <td className="px-2 whitespace-pre">
                            <span className="select-none">{l.type === "add" ? "+" : l.type === "del" ? "-" : l.type === "context" ? " " : ""}</span>
                            {l.text || " "}
                          </td>
                        </tr>
                        {key && composing === key && onAdd && (
                          <tr>
                            <td colSpan={3} className="border-y bg-background p-0 font-sans">
                              <div className="sticky left-0 w-[var(--diff-w,100%)] p-2">
                              <NewCommentForm
                                path={file.path}
                                line={lineNo!}
                                side={side}
                                onCancel={() => setComposing(null)}
                                onSubmit={async (c) => {
                                  if (await onAdd(c)) setComposing(null);
                                }}
                              />
                              </div>
                            </td>
                          </tr>
                        )}
                        {(here.length > 0 || threadsHere.length > 0) && (
                          <tr>
                            <td colSpan={3} className="border-y bg-background p-0 font-sans">
                              <div className="sticky left-0 w-[var(--diff-w,100%)] space-y-2 p-2">
                                {here.map(card)}
                                {threadsHere.map(thread)}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CommentCard({
  comment: c,
  replies,
  provider,
  editable,
  busy,
  onAction,
}: {
  comment: ReviewCommentView;
  replies: DiscussionNoteView[];
  provider: ScmKind;
  editable: boolean;
  busy: boolean;
  onAction: (a: CommentAction) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const discarded = c.status === "DISCARDED";
  const remoteThread = useCommentThread(c.status === "PUBLISHED" ? c.remoteUrl : null);
  return (
    <div
      id={commentAnchorId(c.id)}
      className={cn("scroll-mt-24 rounded-md border border-l-4 bg-card p-2.5 text-sm shadow-xs", SEVERITY_CLASS[c.severity].border, discarded && "opacity-50")}
    >
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={c.severity} />
        <span className={cn("min-w-0 flex-1 font-medium", discarded && "line-through")}>{c.title}</span>
        {c.source === "manual" && (
          <span className="inline-flex items-center gap-0.5 rounded-full bg-sky-100 px-1.5 py-px text-[10px] font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300" title="Written by you">
            <User className="size-3" /> You
          </span>
        )}
        <span className="font-mono text-[11px] text-muted-foreground">
          {c.startLine ? `L${c.startLine}–${c.line}` : `L${c.line}`}
          {c.side === "old" ? " (old)" : ""}
        </span>
        {c.status === "PUBLISHED" ? (
          c.remoteUrl ? (
            <a href={c.remoteUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-emerald-700 hover:underline dark:text-emerald-400">
              Published <ExternalLink className="size-3" />
            </a>
          ) : (
            <span className="text-[11px] text-emerald-700 dark:text-emerald-400">Published</span>
          )
        ) : (
          <span className="text-[11px] text-muted-foreground">{discarded ? "Discarded" : "Draft"}</span>
        )}
        {remoteThread?.resolved && (
          <span className="inline-flex items-center gap-0.5 text-[11px] text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="size-3" /> Resolved
          </span>
        )}
        {remoteThread && <ResolveButton thread={remoteThread} provider={provider} />}
      </div>
      {editing !== null ? (
        <div className="mt-2 space-y-2">
          <Textarea rows={6} value={editing} onChange={(e) => setEditing(e.target.value)} className="font-mono text-xs" />
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button
              size="xs"
              disabled={!editing.trim() || busy}
              onClick={() => {
                onAction({ type: "edit", id: c.id, body: editing });
                setEditing(null);
              }}
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <Markdown className="mt-1.5 text-[13px]">{c.body}</Markdown>
      )}
      {c.suggestion && (
        <div className="mt-2">
          <div className="text-[11px] font-medium text-muted-foreground">Suggested change</div>
          <pre className="mt-0.5 overflow-x-auto rounded border border-emerald-200 bg-emerald-50 p-2 font-mono text-[11px] whitespace-pre dark:border-emerald-900 dark:bg-emerald-950/40">
            {c.suggestion}
          </pre>
        </div>
      )}
      {c.publishError && <p className="mt-1.5 text-xs text-red-600">Publishing failed: {c.publishError}</p>}
      {replies.length > 0 && (
        <div className="mt-2.5 border-t pt-2">
          <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
            {replies.length} repl{replies.length === 1 ? "y" : "ies"} on {SCM_LABEL[provider]}
          </div>
          <DiscussionNotes notes={replies} />
        </div>
      )}
      {editable && c.status !== "PUBLISHED" && editing === null && (
        <div className="mt-2 flex justify-end gap-1">
          {discarded ? (
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => onAction({ type: "restore", id: c.id })}>
              <RotateCcw /> Restore
            </Button>
          ) : (
            <>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => setEditing(c.body)}>
                <Pencil /> Edit
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => onAction({ type: "discard", id: c.id })}>
                <Trash2 /> Discard
              </Button>
              <Button size="xs" variant="outline" disabled={busy} onClick={() => onAction({ type: "publish", id: c.id })}>
                {busy ? <Loader2 className="animate-spin" /> : <Send />} Publish to {SCM_LABEL[provider]}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function NewCommentForm({
  path,
  line,
  side,
  onCancel,
  onSubmit,
}: {
  path: string;
  line: number;
  side: "new" | "old";
  onCancel: () => void;
  onSubmit: (c: NewComment) => Promise<void>;
}) {
  const [severity, setSeverity] = useState<Severity>("minor");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <div className="space-y-2 rounded-md border border-l-4 border-l-sky-500 bg-card p-2.5 text-sm shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium">Your comment</span>
        <span className="font-mono text-[11px] text-muted-foreground">
          {path.split("/").pop()}:{line}
          {side === "old" ? " (old)" : ""}
        </span>
        <span className="flex-1" />
        <Select value={severity} onValueChange={(v) => setSeverity(v as Severity)}>
          <SelectTrigger size="sm" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SEVERITIES.map((s) => (
              <SelectItem key={s} value={s}>
                {SEVERITY_META[s].emoji} {SEVERITY_META[s].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional – defaults to the first line)" className="h-8 text-xs" />
      <Textarea autoFocus rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Comment (Markdown)" className="font-mono text-xs" />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-[11px] text-muted-foreground">Stays a draft until you send the review.</span>
        <Button size="xs" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button
          size="xs"
          disabled={!body.trim() || saving}
          onClick={async () => {
            setSaving(true);
            await onSubmit({ path, line, side, severity, title: title.trim(), body: body.trim() });
            setSaving(false);
          }}
        >
          {saving ? <Loader2 className="animate-spin" /> : <MessageSquarePlus />} Add comment
        </Button>
      </div>
    </div>
  );
}
