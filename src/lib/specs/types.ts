// Shared (client + server) view types for spec changes.
import type { ScmKind } from "@/lib/scm/types";

export type SpecStatus = "GENERATING" | "DRAFT" | "PUBLISHED" | "ERROR";
export type ImplStatus = "RUNNING" | "SUCCEEDED" | "ATTENTION" | "FAILED" | "CANCELLED";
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
  kind: "GENERATE" | "REFINE" | "IMPLEMENT";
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

export interface CheckResultView {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  outputTail: string;
}

export interface DiffFileView {
  path: string;
  action: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface CommandView {
  name: string;
  command: string;
  source: "configured" | "detected";
}

export interface RepoImplementationView {
  /** A local workspace exists. */
  workspace: boolean;
  dirty: boolean;
  /** Local commits not pushed yet. */
  unpushed: number;
  commits: { sha: string; subject: string; pushed: boolean }[];
  pushedAt: string | null;
  checks: CheckResultView[] | null;
  baseline: CheckResultView[] | null;
  tasks: { total: number; complete: number; pending: string[] } | null;
  diff: DiffFileView[] | null;
  mrUrl: string | null;
  mrNumber: number | null;
  setup: CommandView | null;
  commands: CommandView[];
  /** Detected sub-project paths (checked when the change touches them). */
  subprojects: string[];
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
  impl: RepoImplementationView;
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
  runningKind: "GENERATE" | "REFINE" | "IMPLEMENT" | null;
  lastRunChanges: ArtifactChange[];
  artifacts: SpecArtifactView[];
  repos: ChangeRepoView[];
  implStatus: ImplStatus | null;
  implError: string | null;
  runs: AgentRunView[];
  createdAt: string;
  updatedAt: string;
}

export interface ChangeSummary {
  issueKey: string;
  status: SpecStatus;
  implStatus: ImplStatus | null;
  changeId: string;
  repoProvider: ScmKind;
  repository: string;
  repoCount: number;
  valid: boolean | null;
  branchUrl: string | null;
}
