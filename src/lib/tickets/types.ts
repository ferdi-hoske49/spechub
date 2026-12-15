// Ticket sources of a project (shared between client and server).

/** Where the tickets of a project come from: a Jira board or a GitHub Project (v2) with its issues. */
export const TRACKERS = ["jira", "github"] as const;
export type TrackerKind = (typeof TRACKERS)[number];

export const TRACKER_LABEL: Record<TrackerKind, string> = { jira: "Jira", github: "GitHub" };

export const isTrackerKind = (v: unknown): v is TrackerKind => TRACKERS.includes(v as TrackerKind);

/** A GitHub Project (v2) the token can see. */
export interface GithubProjectInfo {
  /** GraphQL node id (PVT_…). */
  id: string;
  title: string;
  number: number;
  url: string;
  /** Login of the user or organization that owns the project. */
  owner: string;
  closed: boolean;
  description: string | null;
}

/** Ticket keys a GitHub issue gets: <REPOSITORY>-<number> (repository name upper-cased, other characters → "_"), drafts DRAFT-<item id>. */
export function githubIssueKey(repository: string, number: number): string {
  return `${githubKeyPrefix(repository)}-${number}`;
}

export function githubKeyPrefix(repository: string): string {
  const name = repository.split("/").pop() ?? repository;
  const p = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!p) return "ISSUE";
  return /^[A-Z]/.test(p) ? p : `R${p}`;
}

export const GITHUB_DRAFT_PREFIX = "DRAFT";
