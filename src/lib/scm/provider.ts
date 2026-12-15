import "server-only";
import type {
  CommitFileChange,
  DiffCommentInput,
  MergeRequestActivity,
  MergeRequestDetail,
  MergeRequestFile,
  MergeRequestFilter,
  MergeRequestRefs,
  MergeRequestSummary,
  MergeRequestThread,
  PullRequestInfo,
  ScmKind,
  ScmRepoInfo,
} from "./types";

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
  /** Name and e-mail of the token owner, for commits SpecHub makes in a local clone (e.g. merging the base branch in). */
  commitIdentity(): Promise<{ name: string; email: string }>;
  getRepo(fullName: string): Promise<ScmRepoInfo>;
  /** Repositories the token can access (for pickers). */
  listRepositories(): Promise<ScmRepoInfo[]>;
  /** Branch names; with `prefix` only branches starting with it. */
  listBranches(fullName: string, prefix?: string): Promise<string[]>;
  /** Branch names containing `text` anywhere (case-insensitive), e.g. a ticket key in feat/KEY-1-foo, KEY-1, bugfix/key-1. */
  searchBranches(fullName: string, text: string): Promise<string[]>;
  /** Head commit SHA of a branch, null if it does not exist. */
  branchHead(fullName: string, branch: string): Promise<string | null>;
  /** Merge base (common ancestor) of two refs, null if it cannot be determined. */
  mergeBase(fullName: string, a: string, b: string): Promise<string | null>;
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
  /** Open pull/merge request from `branch`, or null. With `anyState`: the open one, else the latest merged one (closed ones are ignored); `state` is set. */
  findPullRequest(fullName: string, branch: string, opts?: { anyState?: boolean }): Promise<PullRequestInfo | null>;
  /** Opens a (draft) pull/merge request from `branch` into `baseBranch`. */
  createPullRequest(fullName: string, opts: { branch: string; baseBranch: string; title: string; body: string; draft: boolean }): Promise<PullRequestInfo>;
  /** Web URL of a ref (and optional path) for links in the UI. */
  treeUrl(webUrl: string, ref: string, path?: string): string;

  /* Code review */

  /** Open pull/merge requests of the token owner (across all repositories the token can see). */
  listMergeRequests(filter: MergeRequestFilter): Promise<MergeRequestSummary[]>;
  getMergeRequest(fullName: string, number: number): Promise<MergeRequestDetail>;
  /** Changed files with their unified diff. */
  getMergeRequestFiles(fullName: string, number: number): Promise<MergeRequestFile[]>;
  /** Inline comment on a line of the diff. Fails (AppError 422) when the line is not part of the diff. */
  createDiffComment(fullName: string, number: number, refs: MergeRequestRefs, comment: DiffCommentInput): Promise<{ url: string | null }>;
  /** Top-level comment on the pull/merge request. */
  createMergeRequestNote(fullName: string, number: number, refs: MergeRequestRefs, body: string): Promise<{ url: string | null }>;
  /** Approves the pull/merge request at `headSha` (fails when the head moved on or the author tries to approve their own request). */
  approveMergeRequest(fullName: string, number: number, headSha: string): Promise<void>;
  /** Merges the pull/merge request if the head is still `headSha`; throws an AppError with the provider's reason when it cannot be merged. */
  mergeMergeRequest(fullName: string, number: number, headSha: string): Promise<{ url: string | null }>;
  /** All discussions of the pull/merge request (inline threads with their replies + general comments), without system notes. */
  listMergeRequestThreads(fullName: string, number: number, mrUrl: string): Promise<MergeRequestThread[]>;
  /** Resolves (or reopens) a thread of `listMergeRequestThreads`. Fails (AppError 422) for threads that cannot be resolved (general comments). */
  resolveMergeRequestThread(fullName: string, number: number, threadId: string, resolved: boolean): Promise<void>;
  /** Approvals / formal reviews and the time of the last push (`headSha` = current head of the request). */
  getMergeRequestActivity(fullName: string, number: number, headSha: string): Promise<MergeRequestActivity>;
}
