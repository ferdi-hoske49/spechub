import "server-only";
import { ConfigError } from "@/lib/errors";
import { JiraClient } from "@/lib/jira/client";
import type { BoardTickets, TicketDetail } from "@/lib/jira/types";
import { db } from "@/lib/db";
import { GithubProjectTracker } from "./github";
import { isTrackerKind, TRACKER_LABEL, type TrackerKind } from "./types";

/**
 * Ticket source of a project – a Jira board or a GitHub Project (v2). Everything that reads tickets (boards, ticket pages, the
 * spec agent, pull request texts) or moves them along the pipeline (status sync) goes through this interface.
 */
export interface TicketTracker {
  readonly kind: TrackerKind;
  /** "Jira" / "GitHub" – for messages. */
  readonly label: string;
  getBoardTickets(opts?: { onlyMine?: boolean }): Promise<BoardTickets>;
  getIssue(key: string): Promise<TicketDetail>;
  /** Current status (name + category: new | indeterminate | done). */
  getIssueStatus(key: string): Promise<{ name: string; category: string }>;
  /** Moves the ticket into the first status named in `names` (case-insensitive); null = no such status / transition. */
  transitionTo(key: string, names: string[]): Promise<{ id: string; to: string } | null>;
  /** Link to the ticket (null when it cannot be derived without loading it). */
  browseUrl(key: string): string | null;
}

/** What trackerFor needs to know about a project. */
export interface TrackerProject {
  tracker: TrackerKind | string;
  jiraBoardId: number | null;
  githubProjectId: string | null;
  repositories: { provider: string; fullName: string }[];
}

class JiraTracker implements TicketTracker {
  readonly kind = "jira" as const;
  readonly label = TRACKER_LABEL.jira;

  constructor(
    private jira: JiraClient,
    private boardId: number | null,
  ) {}

  getBoardTickets(opts?: { onlyMine?: boolean }) {
    return this.jira.getBoardTickets(this.boardId, opts);
  }
  getIssue(key: string) {
    return this.jira.getIssue(key);
  }
  getIssueStatus(key: string) {
    return this.jira.getIssueStatus(key);
  }
  transitionTo(key: string, names: string[]) {
    return this.jira.transitionTo(key, names);
  }
  browseUrl(key: string) {
    return `${this.jira.baseUrl}/browse/${encodeURIComponent(key)}`;
  }
}

class GithubTracker implements TicketTracker {
  readonly kind = "github" as const;
  readonly label = TRACKER_LABEL.github;

  constructor(private gh: GithubProjectTracker) {}

  getBoardTickets(opts?: { onlyMine?: boolean }) {
    return this.gh.getBoardTickets(opts);
  }
  getIssue(key: string) {
    return this.gh.getIssue(key);
  }
  getIssueStatus(key: string) {
    return this.gh.getIssueStatus(key);
  }
  transitionTo(key: string, names: string[]) {
    return this.gh.transitionTo(key, names);
  }
  browseUrl(key: string) {
    return this.gh.browseUrl(key);
  }
}

export const trackerKindOf = (p: { tracker: string }): TrackerKind => (isTrackerKind(p.tracker) ? p.tracker : "jira");

/** The project's ticket source, built from the workspace's connection settings (ConfigError when it is not connected). */
export async function trackerFor(project: TrackerProject): Promise<TicketTracker> {
  if (trackerKindOf(project) === "github") {
    const repos = project.repositories.filter((r) => r.provider === "github").map((r) => r.fullName);
    return new GithubTracker(await GithubProjectTracker.create(project.githubProjectId, repos));
  }
  return new JiraTracker(await JiraClient.fromSettings(), project.jiraBoardId);
}

/** trackerFor by project id. */
export async function trackerForProject(projectId: string): Promise<TicketTracker> {
  const p = await db.project.findUnique({ where: { id: projectId }, include: { repositories: true } });
  if (!p) throw new ConfigError("Project not found.");
  return trackerFor(p);
}

/** Problem text when the tracker of a project cannot be used (not connected, nothing selected). */
export function trackerProblem(project: TrackerProject & { name?: string }, err: unknown): string {
  const kind = trackerKindOf(project);
  if (err instanceof ConfigError) {
    if (/No (Jira board|GitHub Project) selected/i.test(err.message)) return err.message;
    return kind === "github"
      ? "GitHub is not connected – connect it in Settings to see the project's issues."
      : "Jira is not connected – connect it in Settings to see incoming tickets.";
  }
  return err instanceof Error ? err.message : String(err);
}
