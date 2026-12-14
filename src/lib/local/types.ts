// Local checkouts + task progress (shared between client and server).
import type { ScmKind } from "@/lib/scm/types";

/** Who does a task: the coding agent (untagged) or the developer (`[human]` tag right after the task number). */
export type TaskOwner = "agent" | "human";

export interface TaskItem {
  /** The task as written in tasks.md (after the checkbox) – identifies it when it is ticked off. */
  text: string;
  /** The task without its owner tag (for display). */
  label: string;
  owner: TaskOwner;
  done: boolean;
  /** 0-based line in tasks.md (to tick the task off by hand). */
  line: number;
}

export interface TaskGroup {
  title: string;
  tasks: TaskItem[];
}

export interface TasksView {
  total: number;
  complete: number;
  /** The `[human]` tasks among them (the developer's part). */
  human: { total: number; complete: number };
  groups: TaskGroup[];
  /** Where tasks.md was read: the working tree, a local branch, or the remote branch. */
  source: "working-tree" | "local-branch" | "remote";
}

export interface LocalCommit {
  sha: string;
  subject: string;
  author: string;
  date: string;
  /** Not on the remote feature branch yet. */
  unpushed: boolean;
}

export interface LocalFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  /** Only in the working tree (not committed). */
  uncommitted: boolean;
}

export interface LocalCheckout {
  /** Working tree the branch is checked out in: the clone or one of its worktrees. */
  dir: string;
  /** The clone (main working tree). */
  cloneDir: string;
  /** The branch is checked out in a separate worktree (git worktree) of the clone. */
  worktree: boolean;
  currentBranch: string | null;
  /** The feature branch is the checked-out branch. */
  checkedOut: boolean;
  /** The branch exists as local branch. */
  branchLocal: boolean;
  /** The remote branch has been fetched (refs/remotes/origin/<branch>). */
  branchFetched: boolean;
  /** Tracked files are modified or staged (untracked files don't count). */
  dirty: boolean;
  /** Changed / untracked paths in the working tree of the branch (0 when it is not checked out). */
  uncommitted: number;
  /** Commits only the local branch has / only the remote has (against the last fetched state). */
  ahead: number;
  behind: number;
  /** Head of the local branch (else of the fetched remote branch). */
  headSha: string | null;
  commits: LocalCommit[];
  files: LocalFile[];
}

export interface RepoLocalView {
  key: string;
  provider: ScmKind;
  fullName: string;
  branch: string;
  baseBranch: string;
  branchUrl: string | null;
  mrUrl: string | null;
  mrNumber: number | null;
  /** null = no folder configured for this workspace / no local clone of this repository found. */
  local: LocalCheckout | null;
  /** Why there is no local checkout. */
  localProblem: string | null;
  tasks: TasksView | null;
  /** OpenSpec's apply slash command for Claude Code (e.g. /opsx:apply), when the local clone has OpenSpec's Claude integration. */
  applyCommand: string | null;
}

export interface ImplementLocalView {
  changeId: string;
  /** Local folder of the workspace (null = not configured). */
  reposDir: string | null;
  repos: RepoLocalView[];
}

/** Result of the merge conflict check of a branch against its base branch (and its own remote state). */
export interface ConflictCheck {
  checkedAt: string;
  branch: string;
  baseBranch: string;
  /** Checked head of the branch (local, including unpushed commits) and of the base branch. */
  headSha: string;
  baseSha: string;
  /** Commits on the base branch the branch does not contain yet. */
  behindBase: number;
  /** Files that conflict when the base branch is merged in (empty = merges cleanly). */
  conflicts: string[];
  /** The remote feature branch has commits the local branch lacks (someone else pushed): how many, and conflicting files. */
  remote: { behind: number; files: string[] } | null;
  /** Fetching failed – the check ran against the last fetched state. */
  fetchError: string | null;
}

/** Local state of the source branch of a pull/merge request (Reviews page). */
export interface MergeRequestLocalView {
  fullName: string;
  branch: string;
  baseBranch: string;
  local: LocalCheckout | null;
  localProblem: string | null;
}
