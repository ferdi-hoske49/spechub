// Workspaces separate project sets (shared between client and server).
// "dev" = work-related projects, "sihu" = private projects. Connections (Jira, GitHub/GitLab, LLM) are global.

export const WORKSPACES = [
  { id: "dev", label: "Dev", description: "Work" },
  { id: "sihu", label: "Sihu", description: "Private" },
] as const;

export type WorkspaceId = (typeof WORKSPACES)[number]["id"];

export const DEFAULT_WORKSPACE: WorkspaceId = "dev";

/** Cookie that remembers the active workspace (readable on the server for the initial render). */
export const WORKSPACE_COOKIE = "spechub-workspace";

export function isWorkspaceId(v: unknown): v is WorkspaceId {
  return WORKSPACES.some((w) => w.id === v);
}

export function workspaceOf(v: unknown): WorkspaceId {
  return isWorkspaceId(v) ? v : DEFAULT_WORKSPACE;
}

export function workspaceLabel(id: WorkspaceId): string {
  return WORKSPACES.find((w) => w.id === id)?.label ?? id;
}
