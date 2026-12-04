import "server-only";
import type { CommitFileChange, PullRequestInfo, ScmKind, ScmRepoInfo } from "./types";

/**
 * Low-level primitives every Git hosting provider implements.
 * Higher-level operations (snapshots, detection, publishing rules) live in ./index.ts and are shared.
 */
export interface ScmProvider {
  readonly kind: ScmKind;
  /** Throws an AppError when the repository path has an invalid format for this provider. */
  validatePath(fullName: string): void;
  /** Login / username of the token owner. */
  whoami(): Promise<string>;
  getRepo(fullName: string): Promise<ScmRepoInfo>;
  /** Repositories the token can access (for pickers). */
  listRepositories(): Promise<ScmRepoInfo[]>;
  /** Branch names; with `prefix` only branches starting with it. */
  listBranches(fullName: string, prefix?: string): Promise<string[]>;
  /** Head commit SHA of a branch, null if it does not exist. */
  branchHead(fullName: string, branch: string): Promise<string | null>;
  /** .tar.gz archive with a single top-level directory. */
  downloadTarball(fullName: string, sha: string): Promise<Buffer>;
  /** Repository-relative paths of all files below `dir` (recursive) at `sha`; [] if the directory does not exist. */
  listFiles(fullName: string, sha: string, dir: string): Promise<string[]>;
  /** Text content of a file at `sha`, null if it does not exist. */
  readFile(fullName: string, sha: string, filePath: string): Promise<string | null>;
  /**
   * Creates `branch` at `baseSha` with exactly one commit that adds/updates `files`.
   * MUST fail with AppError code BRANCH_EXISTS (409) if the branch already exists – never overwrite.
   */
  createBranchWithCommit(
    fullName: string,
    opts: { branch: string; baseSha: string; message: string; files: { path: string; content: string }[] },
  ): Promise<{ commitSha: string }>;
  /**
   * Appends one commit with `changes` to an existing branch. MUST fail with AppError code BRANCH_MOVED (409)
   * if the branch head is no longer `expectedHeadSha` – never force-push.
   */
  commitToBranch(
    fullName: string,
    opts: { branch: string; expectedHeadSha: string; message: string; changes: CommitFileChange[] },
  ): Promise<{ commitSha: string }>;
  /** Open pull/merge request from `branch`, or null. */
  findPullRequest(fullName: string, branch: string): Promise<PullRequestInfo | null>;
  /** Opens a (draft) pull/merge request from `branch` into `baseBranch`. */
  createPullRequest(fullName: string, opts: { branch: string; baseBranch: string; title: string; body: string; draft: boolean }): Promise<PullRequestInfo>;
  /** Web URL of a ref (and optional path) for links in the UI. */
  treeUrl(webUrl: string, ref: string, path?: string): string;
}
