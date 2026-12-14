"use client";

import { useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { CheckCircle2, Copy, FolderGit2, GitBranch, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BranchSync } from "@/components/local/branch-sync";
import { api, fetcher } from "@/lib/client/api";
import type { ScmKind } from "@/lib/scm/types";
import type { MergeRequestLocalView } from "@/lib/local/types";

interface Props {
  provider: ScmKind;
  repository: string;
  number: number;
  /** My own request: also show why there is no local clone (for others' requests that is just noise). */
  mine: boolean;
  onPushed: () => void;
}

/**
 * The PR/MR's source branch in the local clone (or a worktree of it), where Claude Code works on the feedback:
 * new commits can be pushed from here, and the branch is checked for merge conflicts with the target branch.
 */
export function LocalBranchPanel({ provider, repository, number, mine, onPushed }: Props) {
  const q = `provider=${provider}&repo=${encodeURIComponent(repository)}&number=${number}`;
  const { data, mutate } = useSWR<MergeRequestLocalView>(`/api/reviews/merge-requests/local?${q}`, fetcher, {
    refreshInterval: 10_000, // follows Claude Code while it commits fixes
    revalidateOnFocus: true,
    shouldRetryOnError: false,
  });
  const [switching, setSwitching] = useState(false);
  const body = { provider, repository, number };

  if (!data) return null;
  const local = data.local;
  if (!local) {
    if (!mine || !data.localProblem) return null;
    return <p className="rounded-xl border bg-card px-3 py-2 text-xs text-muted-foreground">Local branch: {data.localProblem}</p>;
  }
  if (!local.checkedOut && !local.branchLocal && !mine) return null;

  const checkout = async () => {
    setSwitching(true);
    try {
      const r = await api<{ action: string }>("/api/reviews/merge-requests/local/checkout", { method: "POST", json: body });
      toast.success(r.action === "already" ? "Already checked out" : `${data.branch} checked out`);
    } catch (err) {
      toast.error((err as Error).message, { duration: 12_000 });
    } finally {
      setSwitching(false);
      void mutate();
    }
  };

  const copyCd = async () => {
    try {
      await navigator.clipboard.writeText(`cd "${local.dir}" && claude`);
      toast.success("Command copied");
    } catch {
      toast.error("Could not access the clipboard");
    }
  };

  return (
    <section className="space-y-3 rounded-xl border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <FolderGit2 className="size-4 text-muted-foreground" />
        <span className="font-medium">Local branch</span>
        <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 text-xs" title={local.worktree ? `Worktree of ${local.cloneDir}` : local.dir}>
          {local.dir}
        </code>
        {local.checkedOut ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
            <CheckCircle2 className="size-3" /> {local.worktree ? "Checked out in a worktree" : "Checked out"}
          </span>
        ) : (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            {local.currentBranch ? `On ${local.currentBranch}` : "Detached HEAD"}
          </span>
        )}
        <span className="flex-1" />
        {local.checkedOut ? (
          <Button size="sm" variant="ghost" onClick={() => void copyCd()} title="Copy a command that starts Claude Code in this working tree">
            <Copy /> cd + claude
          </Button>
        ) : (
          <Button size="sm" onClick={checkout} disabled={switching} title={local.dirty ? "The clone has uncommitted changes to tracked files – commit or stash them first" : "Fetch the branch and switch to it"}>
            {switching ? <Loader2 className="animate-spin" /> : <GitBranch />} Check out {data.branch}
          </Button>
        )}
      </div>
      {(local.branchLocal || local.branchFetched) && (
        <BranchSync
          local={local}
          branch={data.branch}
          baseBranch={data.baseBranch}
          repoName={repository}
          pushUrl="/api/reviews/merge-requests/local/push"
          conflictsUrl="/api/reviews/merge-requests/local/conflicts"
          body={body}
          onPushed={() => {
            void mutate();
            onPushed();
          }}
        />
      )}
    </section>
  );
}
