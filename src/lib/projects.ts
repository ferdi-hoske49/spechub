import "server-only";
import { db } from "@/lib/db";
import { AppError, ConfigError } from "@/lib/errors";
import type { Project, ProjectRepository } from "@/generated/prisma/client";

export interface ProjectRepositoryView {
  fullName: string;
  baseBranch: string;
}

export interface ProjectView {
  id: string;
  name: string;
  jiraBoardId: number | null;
  jiraBoardName: string;
  onlyMyTickets: boolean;
  /** Ordered; the first repository is the default target for new specs. */
  repositories: ProjectRepositoryView[];
  changeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectInput {
  name?: string;
  jiraBoardId?: number | null;
  jiraBoardName?: string | null;
  onlyMyTickets?: boolean;
  /** Replaces the full repository list (order = priority). */
  repositories?: { fullName: string; baseBranch?: string }[];
}

type ProjectWithRepos = Project & { repositories: ProjectRepository[]; _count?: { changes: number } };

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function toView(p: ProjectWithRepos): ProjectView {
  return {
    id: p.id,
    name: p.name,
    jiraBoardId: p.jiraBoardId,
    jiraBoardName: p.jiraBoardName ?? "",
    onlyMyTickets: p.onlyMyTickets,
    repositories: [...p.repositories].sort((a, b) => a.position - b.position).map((r) => ({ fullName: r.fullName, baseBranch: r.baseBranch })),
    changeCount: p._count?.changes ?? 0,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

const include = { repositories: true, _count: { select: { changes: true } } } as const;

export async function listProjects(): Promise<ProjectView[]> {
  const rows = await db.project.findMany({ include, orderBy: { createdAt: "asc" } });
  return rows.map(toView);
}

export async function getProject(id: string): Promise<ProjectView> {
  const row = await db.project.findUnique({ where: { id }, include });
  if (!row) throw new AppError("Project not found.", 404, "PROJECT_NOT_FOUND");
  return toView(row);
}

function normalizeRepositories(input: NonNullable<ProjectInput["repositories"]>) {
  const seen = new Set<string>();
  const out: { fullName: string; baseBranch: string }[] = [];
  for (const r of input) {
    const fullName = (r.fullName ?? "").trim().replace(/^https?:\/\/[^/]+\//, "").replace(/\.git$/, "").replace(/\/+$/, "");
    if (!fullName) continue;
    if (!REPO_RE.test(fullName)) throw new AppError(`Invalid repository "${r.fullName}" – expected owner/repo.`);
    const key = fullName.toLowerCase();
    if (seen.has(key)) throw new AppError(`Repository ${fullName} is listed twice.`);
    seen.add(key);
    out.push({ fullName, baseBranch: (r.baseBranch ?? "").trim() || "main" });
  }
  return out;
}

function projectData(input: ProjectInput) {
  const data: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new AppError("The project name must not be empty.");
    if (name.length > 100) throw new AppError("The project name is too long (max 100 characters).");
    data.name = name;
  }
  if (input.jiraBoardId !== undefined) data.jiraBoardId = input.jiraBoardId === null ? null : Number(input.jiraBoardId) || null;
  if (input.jiraBoardName !== undefined) data.jiraBoardName = input.jiraBoardName?.trim() || null;
  if (input.onlyMyTickets !== undefined) data.onlyMyTickets = !!input.onlyMyTickets;
  return data;
}

export async function createProject(input: ProjectInput): Promise<ProjectView> {
  if (!input.name?.trim()) throw new AppError("Please enter a project name.");
  const repos = normalizeRepositories(input.repositories ?? []);
  const row = await db.project.create({
    data: {
      ...(projectData(input) as { name: string }),
      repositories: { create: repos.map((r, i) => ({ ...r, position: i })) },
    },
    include,
  });
  return toView(row);
}

export async function updateProject(id: string, input: ProjectInput): Promise<ProjectView> {
  await getProject(id);
  const data = projectData(input);
  await db.$transaction(async (tx) => {
    if (Object.keys(data).length) await tx.project.update({ where: { id }, data });
    if (input.repositories) {
      const repos = normalizeRepositories(input.repositories);
      await tx.projectRepository.deleteMany({ where: { projectId: id } });
      for (const [i, r] of repos.entries()) await tx.projectRepository.create({ data: { projectId: id, ...r, position: i } });
      await tx.project.update({ where: { id }, data: { updatedAt: new Date() } });
    }
  });
  return getProject(id);
}

export async function deleteProject(id: string) {
  await getProject(id);
  await db.project.delete({ where: { id } });
}

/** Resolves the target repository of a project (default: the first one). */
export function pickRepository(p: ProjectView, fullName?: string | null): ProjectRepositoryView {
  if (!p.repositories.length) throw new ConfigError(`Project “${p.name}” has no GitHub repository. Add one under Projects.`);
  if (!fullName) return p.repositories[0];
  const r = p.repositories.find((x) => x.fullName.toLowerCase() === fullName.toLowerCase());
  if (!r) throw new AppError(`Repository ${fullName} is not part of project “${p.name}”.`, 400);
  return r;
}
