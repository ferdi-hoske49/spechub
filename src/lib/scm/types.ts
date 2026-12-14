// Source-code-management (Git hosting) abstraction: GitHub and GitLab.
// Shared between client and server (types only).

export type ScmKind = "github" | "gitlab";

export const SCM_KINDS: ScmKind[] = ["github", "gitlab"];

export const SCM_LABEL: Record<ScmKind, string> = { github: "GitHub", gitlab: "GitLab" };

export function isScmKind(v: unknown): v is ScmKind {
  return v === "github" || v === "gitlab";
}

/** A repository reference: provider + full path (GitHub: owner/repo, GitLab: group/sub/project). */
export interface RepoKey {
  provider: ScmKind;
  fullName: string;
}

/** Stable string key of a repository: "<provider>:<fullName>" (used for artifacts and pickers). */
export function repoKeyOf(r: RepoKey): string {
  return `${r.provider}:${r.fullName}`;
}

export function parseRepoKey(key: string): RepoKey | null {
  const i = key.indexOf(":");
  if (i < 0) return null;
  const provider = key.slice(0, i);
  return isScmKind(provider) ? { provider, fullName: key.slice(i + 1) } : null;
}

export function sameRepo(a: RepoKey, b: RepoKey): boolean {
  return a.provider === b.provider && a.fullName.toLowerCase() === b.fullName.toLowerCase();
}

export interface PullRequestInfo {
  url: string;
  number: number;
  draft: boolean;
  /** Set by lookups that also return finished requests (findPullRequest with anyState). */
  state?: "open" | "merged" | "closed";
}

/** One file change of a commit pushed through the provider API. */
export interface CommitFileChange {
  path: string;
  /** create / update require `content`. */
  action: "create" | "update" | "delete";
  content?: Buffer;
  executable?: boolean;
}

export interface ScmRepoInfo {
  fullName: string;
  defaultBranch: string;
  /** null = could not be determined with this token (e.g. GitLab fine-grained token without "User: Read"). */
  canPush: boolean | null;
  private: boolean;
  webUrl: string;
}

export interface ExistingSpecLocation {
  provider: ScmKind;
  repository: string;
  source: "base-branch" | "branch";
  ref: string; // branch name
  path: string; // openspec/changes/<id> (may be inside archive/)
  changeId: string;
  archived: boolean;
  url: string;
  /** name = the folder name carries the ticket key · branch = the folder was added on the ticket branch (not on the base branch). */
  matchedBy: "name" | "branch";
}

/** A branch whose name carries the ticket key, with its pull/merge request (open, else merged; closed ones are ignored). */
export interface ExistingBranch {
  provider: ScmKind;
  repository: string;
  name: string;
  url: string;
  headSha: string | null;
  mr: { number: number; url: string; state: "open" | "merged" | "closed"; draft: boolean } | null;
}

export interface ExistingDetection {
  specs: ExistingSpecLocation[];
  branches: ExistingBranch[];
  /** Repositories that could not be checked (multi-repository projects). */
  errors?: string[];
}

/* ------------------------------------------------------------------ */
/* Pull / merge requests (code review)                                 */
/* ------------------------------------------------------------------ */

/** "authored" = opened by the token owner · "review-requested" = the token owner is a requested reviewer. */
export type MergeRequestFilter = "authored" | "review-requested";

export interface MergeRequestSummary {
  provider: ScmKind;
  repository: string;
  /** GitHub PR number / GitLab MR iid. */
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
  /** Not every list endpoint returns branches (GitHub search does not). */
  sourceBranch: string | null;
  targetBranch: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MergeRequestDetail extends MergeRequestSummary {
  sourceBranch: string;
  targetBranch: string;
  description: string;
  state: string;
  headSha: string;
  /** Diff base: merge base of source and target. */
  baseSha: string;
  /** GitLab diff_refs.start_sha (target head the diff was computed against); null on GitHub. */
  startSha: string | null;
  reviewers: string[];
}

export interface MergeRequestFile {
  path: string;
  oldPath: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  /** Unified diff hunks starting with "@@"; null when the provider omits it (binary / too large). */
  patch: string | null;
}

/** Diff refs a comment position is computed against. */
export interface MergeRequestRefs {
  headSha: string;
  baseSha: string;
  startSha: string | null;
  url: string;
}

/** One comment of a discussion on a pull/merge request. `id` is the provider's comment/note id. */
export interface MergeRequestNote {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  url: string | null;
}

/** A discussion on a pull/merge request: an inline thread on a diff line (path/line set) or a general comment. */
export interface MergeRequestThread {
  id: string;
  path: string | null;
  line: number | null;
  /** Diff side `line` refers to (inline threads; null for general comments or when unknown). */
  side?: "new" | "old" | null;
  /** GitHub: the line no longer exists in the current diff (comment on an older version). */
  outdated?: boolean;
  /** GitLab: head commit of the diff version the thread's position refers to (outdated when it is not the current head). */
  positionHeadSha?: string | null;
  /** GitLab: whether the resolvable thread is resolved · GitHub: not available (null). */
  resolved: boolean | null;
  /** Oldest first; the first note started the thread. */
  notes: MergeRequestNote[];
}

/** A formal review event: GitHub reviews (chronological) · GitLab approvals (no time). */
export interface MergeRequestReviewEvent {
  user: string;
  state: "approved" | "changes_requested" | "commented" | "dismissed";
  /** null when the provider does not say (GitLab approvals). */
  at: string | null;
}

/** What happened on a pull/merge request apart from its comments: formal reviews and when its head last moved. */
export interface MergeRequestActivity {
  reviews: MergeRequestReviewEvent[];
  /** When the source branch was last pushed (GitLab: latest diff version · GitHub: committer date of the head); null if unknown. */
  lastPushAt: string | null;
}

/** An inline comment on one line of the diff. Exactly one of newLine / oldLine is set for added / removed lines, both for context lines. */
export interface DiffCommentInput {
  path: string;
  oldPath: string;
  newLine: number | null;
  oldLine: number | null;
  /** First line (same side) of a multi-line comment. */
  startLine?: number | null;
  body: string;
}

export interface PublishResult {
  branch: string;
  commitSha: string;
  baseSha: string;
  branchUrl: string;
  addedConfig: boolean;
}
