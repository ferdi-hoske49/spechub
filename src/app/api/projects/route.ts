import { json, readJson } from "@/lib/api/handler";
import { createProject, listProjects, type ProjectInput } from "@/lib/projects";

export const dynamic = "force-dynamic";

export const GET = json(async () => ({ projects: await listProjects() }));

export const POST = json(async (req: Request) => createProject(await readJson<ProjectInput>(req)));
