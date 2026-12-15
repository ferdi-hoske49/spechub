"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ClipboardCopy, GitMerge, Loader2, RefreshCw, Upload, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import { timeAgo } from "@/components/reviews/review-meta";
import type { ConflictCheck, LocalCheckout } from "@/lib/local/types";

interface Props {
  local: LocalCheckout;
  branch: string;
  baseBranch: string;
  /** Shown in toasts ("… in owner/repo"). */
  repoName: string;
  /** POST endpoints and the body they take (identifies the repository / request). */
  pushUrl: string;
  conflictsUrl: string;
  /** Merges the base branch into the local branch. */
  mergeUrl: string;
  body: Record<string, unknown>;
  /** After a push: reload what depends on the remote branch. */
  onPushed: () => void;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Prompt for Claude Code to bring the branch up to date and resolve the conflicts (merge, not rebase: pushed commits stay as they are). */
function conflictPrompt(branch: string, baseBranch: string, check: ConflictCheck): string {
  const lines: string[] = [];
  if (check.remote) {
    lines.push(
      `The remote branch ${branch} has ${plural(check.remote.behind, "commit")} that the local branch does not have yet.`,
      `Run \`git fetch origin ${branch}\` and merge \`origin/${branch}\` into the local branch (\`git merge origin/${branch}\`, no rebase – the pushed commits must stay unchanged).`,
      check.remote.files.length ? `Expect conflicts in: ${check.remote.files.join(", ")}.` : "",
      "",
    );
  }
  if (check.conflicts.length) {
    lines.push(
      `${check.remote ? "Then merge" : "Merge"} the current \`${baseBranch}\` into \`${branch}\`: \`git fetch origin ${baseBranch} && git merge origin/${baseBranch}\` (no rebase – the branch is already pushed).`,
      `It conflicts in these files: ${check.conflicts.join(", ")}.`,
      "",
    );
  }
  lines.push(
    `Resolve every conflict so that the intent of both sides is kept – read the commits on ${check.conflicts.length ? baseBranch : branch} that touched the conflicting files to understand what changed there.`,
    "Do not drop changes of the other side just to make the merge go through; if two changes are genuinely incompatible, stop and tell me.",
    "Afterwards run the project's build, linter and tests and fix what the merge broke. Commit the merge and do not push – I push from SpecHub.",
  );
  return lines.filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== "")).join("\n").trim() + "\n";
}

/**
 * Follows the branch Claude Code works on: offers to push new commits (fast-forward only) and checks whether the branch
 * still merges cleanly into its base branch. The check reruns whenever the branch head moves.
 */
export function BranchSync({ local, branch, baseBranch, repoName, pushUrl, conflictsUrl, mergeUrl, body, onPushed }: Props) {
  const [pushing, setPushing] = useState(false);
  const [merging, setMerging] = useState(false);
  const bodyKey = JSON.stringify(body);
  const check = useSWR<ConflictCheck>(
    local.headSha ? ["conflicts", conflictsUrl, bodyKey, local.headSha] : null,
    () => api<ConflictCheck>(conflictsUrl, { method: "POST", json: body }),
    { revalidateOnFocus: false, refreshInterval: 120_000, shouldRetryOnError: false, keepPreviousData: true },
  );

  // Claude Code committed something new: say so once, the button is right there.
  const lastAhead = useRef<number | null>(null);
  useEffect(() => {
    if (lastAhead.current !== null && local.ahead > lastAhead.current) {
      toast.info(`${plural(local.ahead - lastAhead.current, "new commit")} on ${branch} in ${repoName} – ready to push`);
    }
    lastAhead.current = local.ahead;
  }, [local.ahead, branch, repoName]);

  const push = async () => {
    setPushing(true);
    try {
      const r = await api<{ pushed: number }>(pushUrl, { method: "POST", json: body });
      toast.success(r.pushed ? `${plural(r.pushed, "commit")} pushed to ${branch}` : "Nothing to push – the remote branch is up to date");
      onPushed();
      void check.mutate();
    } catch (err) {
      toast.error((err as Error).message, { duration: 12_000 });
      onPushed(); // the fetch may have revealed new remote commits
    } finally {
      setPushing(false);
    }
  };

  const mergeBase = async () => {
    setMerging(true);
    try {
      const r = await api<{ action: "merged" | "fast-forward" | "up-to-date"; commits: number }>(mergeUrl, { method: "POST", json: body });
      toast.success(
        r.action === "up-to-date"
          ? `${branch} is already up to date with ${baseBranch}`
          : `${plural(r.commits, "commit")} of ${baseBranch} merged into ${branch}${r.action === "fast-forward" ? " (fast-forward)" : ""} – push to update the remote branch`,
      );
    } catch (err) {
      toast.error((err as Error).message, { duration: 12_000 });
    } finally {
      setMerging(false);
      onPushed(); // reload the checkout: new head, commits ahead
      void check.mutate();
    }
  };

  const copyPrompt = async (c: ConflictCheck) => {
    try {
      await navigator.clipboard.writeText(conflictPrompt(branch, baseBranch, c));
      toast.success(`Prompt copied – paste it into Claude Code in ${local.dir}`);
    } catch {
      toast.error("Could not access the clipboard");
    }
  };

  const unpushed = local.branchLocal && local.branchFetched ? local.ahead : 0;
  const c = check.data;
  const hasConflicts = !!c && (c.conflicts.length > 0 || (c.remote?.files.length ?? 0) > 0);

  return (
    <div className="space-y-2">
      {/* Push */}
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-2 text-sm",
          unpushed > 0 ? "border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40" : "bg-muted/20",
        )}
      >
        <Upload className={cn("size-4 shrink-0", unpushed > 0 ? "text-amber-600" : "text-muted-foreground")} />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="font-medium">
            {!local.branchLocal
              ? "No local commits yet"
              : !local.branchFetched
                ? "The branch is not on the remote"
                : unpushed > 0
                  ? `${plural(unpushed, "commit")} not pushed yet`
                  : "Everything committed is pushed"}
          </div>
          <div className="space-y-0.5 text-xs text-muted-foreground">
            {local.uncommitted > 0 && (
              <div>
                {plural(local.uncommitted, "uncommitted change")} in the working tree – Claude Code may still be at it. Only committed work is pushed.
              </div>
            )}
            {local.behind > 0 && (
              <div className="text-amber-700 dark:text-amber-400">
                The remote branch has {plural(local.behind, "commit")} the local one lacks – merge them first (see the conflict check).
              </div>
            )}
          </div>
        </div>
        {local.branchLocal && local.branchFetched && (
          <Button size="sm" onClick={push} disabled={pushing || unpushed === 0} variant={unpushed > 0 ? "default" : "outline"} title="git push (fast-forward only, never forced) with SpecHub's token">
            {pushing ? <Loader2 className="animate-spin" /> : <Upload />} {unpushed > 0 ? `Push ${plural(unpushed, "commit")}` : "Push"}
          </Button>
        )}
      </div>

      {/* Merge conflicts */}
      <div
        className={cn(
          "flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-md border px-3 py-2 text-sm",
          hasConflicts ? "border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/40" : "bg-muted/20",
        )}
      >
        {!c ? (
          check.error ? (
            <XCircle className="mt-0.5 size-4 shrink-0 text-red-600" />
          ) : (
            <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" />
          )
        ) : hasConflicts ? (
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600" />
        ) : c.remote ? (
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
        ) : (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          {!c ? (
            <div className={cn(check.error ? "text-red-600" : "text-muted-foreground")}>
              {check.error ? (check.error as Error).message : `Checking for merge conflicts with ${baseBranch}…`}
            </div>
          ) : (
            <>
              <div className="font-medium">
                {c.conflicts.length > 0
                  ? `Conflicts with ${baseBranch} in ${plural(c.conflicts.length, "file")}`
                  : c.behindBase > 0
                    ? `Merges cleanly into ${baseBranch}`
                    : `Up to date with ${baseBranch}`}
                {c.behindBase > 0 && <span className="font-normal text-muted-foreground"> · {baseBranch} is {plural(c.behindBase, "commit")} ahead</span>}
              </div>
              {c.conflicts.length > 0 && <FileList files={c.conflicts} />}
              {c.remote && (
                <div className={cn("text-xs", c.remote.files.length ? "text-red-700 dark:text-red-400" : "text-amber-700 dark:text-amber-400")}>
                  The remote {branch} has {plural(c.remote.behind, "commit")} the local branch lacks
                  {c.remote.files.length ? ` – they conflict with your local commits in ${plural(c.remote.files.length, "file")}:` : " – they merge cleanly, pull them before pushing."}
                  {c.remote.files.length > 0 && <FileList files={c.remote.files} />}
                </div>
              )}
              <div className="text-[11px] text-muted-foreground">
                Committed state {c.headSha.slice(0, 7)} against {baseBranch} {c.baseSha.slice(0, 7)} · checked {timeAgo(c.checkedAt)}
                {local.uncommitted > 0 && " · uncommitted changes are not included"}
                {c.fetchError && <span className="text-amber-700 dark:text-amber-400"> · fetch failed, last known remote state: {c.fetchError}</span>}
              </div>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {c && c.behindBase > 0 && c.conflicts.length === 0 && local.branchLocal && !(c.remote && local.ahead > 0) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void mergeBase()}
              disabled={merging || (local.checkedOut && local.dirty)}
              title={
                local.checkedOut && local.dirty
                  ? "Uncommitted changes to tracked files – commit or stash them first"
                  : `git merge origin/${baseBranch} into the local ${branch} (merge, no rebase) – push afterwards`
              }
            >
              {merging ? <Loader2 className="animate-spin" /> : <GitMerge />} Merge {baseBranch} into branch
            </Button>
          )}
          {c && (hasConflicts || c.remote) && (
            <Button size="sm" variant="outline" onClick={() => void copyPrompt(c)} title="Copy a prompt that lets Claude Code merge and resolve the conflicts">
              <ClipboardCopy /> Copy prompt for Claude Code
            </Button>
          )}
          <Button size="icon-sm" variant="ghost" onClick={() => void check.mutate()} disabled={check.isValidating || !local.headSha} title="Check again (fetches the base branch)">
            {check.isValidating ? <Loader2 className="animate-spin" /> : c ? <RefreshCw /> : <GitMerge />}
          </Button>
        </div>
      </div>
    </div>
  );
}

function FileList({ files }: { files: string[] }) {
  return (
    <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto">
      {files.map((f) => (
        <li key={f} className="truncate font-mono text-[12px]" title={f}>
          {f}
        </li>
      ))}
    </ul>
  );
}
