import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_WORKSPACE, WORKSPACES, type WorkspaceId } from "@/lib/workspaces";

/**
 * The workspace a piece of server work belongs to. Settings (Jira, GitHub / GitLab, LLM, Claude, …) are stored per workspace,
 * so everything that reads them – including background agent runs started by a request – needs to know which one applies.
 * The API wrapper (src/lib/api/handler.ts) sets it per request: ?workspace= / cookie, or the workspace of the project in the URL.
 */
const store = new AsyncLocalStorage<{ workspace: WorkspaceId }>();

export function runInWorkspace<T>(workspace: WorkspaceId, fn: () => T): T {
  return store.run({ workspace }, fn);
}

/** Workspace of the running request / run (default workspace outside of any). */
export function currentWorkspace(): WorkspaceId {
  return store.getStore()?.workspace ?? DEFAULT_WORKSPACE;
}

/** Row id of a workspace's settings (dev = 1 keeps the former singleton row). */
export function settingsIdOf(workspace: WorkspaceId): number {
  return WORKSPACES.findIndex((w) => w.id === workspace) + 1;
}
