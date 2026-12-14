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
  board: { id: number; name: string; type: string };
  groups: TicketGroup[];
  /** true = only issues assigned to the authenticated Jira account. */
  onlyMine: boolean;
  loadedAt: string;
  /** Pipeline stage of tickets moved by hand on SpecHub's board (e.g. a no-code ticket marked as done), by issue key. */
  manualStages?: Record<string, string>;
}

export interface TicketDetail extends TicketSummary {
  url: string;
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
