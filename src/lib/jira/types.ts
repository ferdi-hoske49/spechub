import type { TrackerKind } from "@/lib/tickets/types";

export interface TicketSummary {
  id: string;
  key: string;
  summary: string;
  status: string;
  statusCategory: "new" | "indeterminate" | "done" | string;
  issueType: string;
  issueTypeIconUrl: string | null;
  priority: string | null;
  assignee: string | null;
  updated: string | null;
}

/** Ticket shapes of all trackers (Jira, GitHub Projects) – the names stem from Jira. */
export type TicketGroupKind = "active" | "future" | "closed" | "backlog" | "board";

export interface TicketGroup {
  id: string;
  kind: TicketGroupKind;
  name: string;
  startDate: string | null;
  endDate: string | null;
  issues: TicketSummary[];
  truncated: boolean;
}

export interface BoardTickets {
  /** Jira: board id + type (scrum / kanban / simple) · GitHub: project number + type "github". */
  board: { id: number | string; name: string; type: string; url?: string | null };
  tracker: TrackerKind;
  groups: TicketGroup[];
  /** true = only issues assigned to the authenticated Jira account. */
  onlyMine: boolean;
  loadedAt: string;
  /** Pipeline stage of tickets moved by hand on SpecHub's board (e.g. a no-code ticket marked as done), by issue key. */
  manualStages?: Record<string, string>;
}

export interface TicketDetail extends TicketSummary {
  tracker: TrackerKind;
  url: string;
  /** GitHub: owner/repo of the issue (null for drafts and Jira tickets). */
  repository?: string | null;
  description: string; // markdown
  acceptanceCriteria: string | null; // markdown
  acceptanceCriteriaField: string | null;
  labels: string[];
  components: string[];
  reporter: string | null;
  created: string | null;
  parent: { key: string; summary: string; issueType: string } | null;
  subtasks: { key: string; summary: string; status: string }[];
  links: { type: string; direction: string; key: string; summary: string; status: string }[];
  comments: { author: string; created: string; body: string }[];
  sprint: string | null;
  fixVersions: string[];
}

export interface JiraBoard {
  id: number;
  name: string;
  type: string;
  projectKey: string | null;
}
