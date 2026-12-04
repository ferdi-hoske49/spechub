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
}

export interface ExistingDetection {
  specs: ExistingSpecLocation[];
  branches: { provider: ScmKind; repository: string; name: string; url: string }[];
  /** Repositories that could not be checked (multi-repository projects). */
  errors?: string[];
}

export interface PublishResult {
  branch: string;
  commitSha: string;
  baseSha: string;
  branchUrl: string;
  addedConfig: boolean;
}
