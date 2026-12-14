import "server-only";
import { db } from "@/lib/db";
import { AppError, errorMessage } from "@/lib/errors";
import { runInWorkspace } from "@/lib/workspace-context";
import { isWorkspaceId, WORKSPACE_COOKIE, workspaceOf, type WorkspaceId } from "@/lib/workspaces";

/** Workspace of a request: the project in the URL decides, else ?workspace=, else the cookie of the browser. */
async function resolveWorkspace(args: unknown[]): Promise<WorkspaceId> {
  const req = args[0] instanceof Request ? args[0] : null;
  const params = await (args[1] as { params?: Promise<Record<string, string | string[]>> } | undefined)?.params?.catch(() => undefined);
  const projectId = params?.projectId;
  if (typeof projectId === "string") {
    const p = await db.project.findUnique({ where: { id: projectId }, select: { workspace: true } });
    if (p) return workspaceOf(p.workspace);
  }
  if (!req) return workspaceOf(undefined);
  const q = new URL(req.url).searchParams.get("workspace");
  if (isWorkspaceId(q)) return q;
  const cookie = req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${WORKSPACE_COOKIE}=`));
  return workspaceOf(cookie?.slice(WORKSPACE_COOKIE.length + 1));
}

/** Wraps a route handler and converts thrown errors to JSON responses. */
export function json<TArgs extends unknown[]>(fn: (...args: TArgs) => Promise<unknown>) {
  return async (...args: TArgs): Promise<Response> => {
    try {
      const workspace = await resolveWorkspace(args);
      const result = await runInWorkspace(workspace, () => fn(...args));
      if (result instanceof Response) return result;
      return Response.json(result ?? { ok: true });
    } catch (err) {
      if (err instanceof AppError) {
        return Response.json({ error: err.message, code: err.code }, { status: err.status });
      }
      console.error("[spechub] unhandled error", err);
      return Response.json({ error: errorMessage(err) }, { status: 500 });
    }
  };
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}
