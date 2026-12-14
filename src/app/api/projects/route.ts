import { json, readJson } from "@/lib/api/handler";
import { createProject, listProjects, type ProjectInput } from "@/lib/projects";
import { isWorkspaceId } from "@/lib/workspaces";

export const dynamic = "force-dynamic";

/** ?workspace=dev|sihu lists only the projects of that workspace. */
export const GET = json(async (req: Request) => {
  const ws = new URL(req.url).searchParams.get("workspace");
  return { projects: await listProjects(isWorkspaceId(ws) ? ws : undefined) };
});

export const POST = json(async (req: Request) => createProject(await readJson<ProjectInput>(req)));
