// Shared (client + server) view types for spec changes.
import type { ScmKind } from "@/lib/scm/types";

export type SpecStatus = "GENERATING" | "DRAFT" | "PUBLISHED" | "ERROR";
export type RepoScope = "single" | "auto";

export interface ValidationIssueView {
  level: string;
  path: string;
  message: string;
}

export interface ValidationView {
  valid: boolean;
  issues: ValidationIssueView[];
  ranAt: string;
}

export interface ArtifactChange {
  path: string;
  action: "added" | "modified" | "deleted";
  /** Repository name in multi-repository changes. */
  repository?: string;
}

export interface SpecArtifactView {
  /** "<provider>:<fullName>" */
  repoKey: string;
  repository: string;
  filePath: string;
  content: string;
  previousContent: string | null;
  changedInLastRun: boolean;
  updatedAt: string;
}

export interface AgentRunView {
  id: string;
  kind: "GENERATE" | "REFINE";
  instruction: string | null;
  status: string;
  summary: string | null;
  error: string | null;
  model: string | null;
  costUsd: number | null;
  changes: ArtifactChange[];
  startedAt: string;
  finishedAt: string | null;
}

export interface ChangeRepoView {
  key: string;
  provider: ScmKind;
  fullName: string;
  baseBranch: string;
  primary: boolean;
  artifactCount: number;
  valid: boolean | null;
  validation: ValidationView | null;
  branch: string | null;
  branchUrl: string | null;
  plannedBranch: string;
  publishedCommitSha: string | null;
  publishedAt: string | null;
  /** Pull / merge request opened from the feature branch. */
  mrUrl: string | null;
  mrNumber: number | null;
}

export interface SpecChangeView {
  id: string;
  projectId: string;
  issueKey: string;
  jiraIssueId: string;
  changeId: string;
  status: SpecStatus;
  repoScope: RepoScope;
  /** Primary repository. */
  repoProvider: ScmKind;
  repository: string;
  baseBranch: string;
  baseCommitSha: string | null;
  branch: string | null;
  branchUrl: string | null;
  plannedBranch: string;
  publishedCommitSha: string | null;
  publishedAt: string | null;
  error: string | null;
  valid: boolean | null;
  validation: ValidationView | null;
  canUndo: boolean;
  running: boolean;
  /** Kind of the active run (when running). */
  runningKind: "GENERATE" | "REFINE" | null;
  lastRunChanges: ArtifactChange[];
  artifacts: SpecArtifactView[];
  repos: ChangeRepoView[];
  runs: AgentRunView[];
  createdAt: string;
  updatedAt: string;
}

export interface ChangeSummary {
  issueKey: string;
  status: SpecStatus;
  changeId: string;
  repoProvider: ScmKind;
  repository: string;
  repoCount: number;
  valid: boolean | null;
  branchUrl: string | null;
}
