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

export interface ScmRepoInfo {
  fullName: string;
  defaultBranch: string;
  canPush: boolean;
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
