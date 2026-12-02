// Shared (client + server) view types for spec changes.
import type { ScmKind } from "@/lib/scm/types";

export type SpecStatus = "GENERATING" | "DRAFT" | "PUBLISHED" | "ERROR";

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
}

export interface SpecArtifactView {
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
  changes: ArtifactChange[];
  startedAt: string;
  finishedAt: string | null;
}

export interface SpecChangeView {
  id: string;
  projectId: string;
  issueKey: string;
  jiraIssueId: string;
  changeId: string;
  status: SpecStatus;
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
  lastRunChanges: ArtifactChange[];
  artifacts: SpecArtifactView[];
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
  valid: boolean | null;
  branchUrl: string | null;
}
