import "server-only";
import { db } from "@/lib/db";
import { AppError, ConfigError } from "@/lib/errors";
import { normalizeRepoPath } from "@/lib/scm/normalize";
import type { Project, ProjectRepository } from "@/generated/prisma/client";
import { isScmKind, SCM_LABEL, type RepoKey, type ScmKind } from "@/lib/scm/types";
import { isWorkspaceId, workspaceOf, type WorkspaceId } from "@/lib/workspaces";
import { isTrackerKind, type TrackerKind } from "@/lib/tickets/types";

export interface ProjectRepositoryView {
  provider: ScmKind;
  fullName: string;
  baseBranch: string;
  /** Implementation stage: empty = auto-detect. */
  setupCommand: string;
  /** One per line, optionally "name: command". Empty = auto-detect. */
  checkCommands: string;
}

export interface ProjectView {
  id: string;
  name: string;
  workspace: WorkspaceId;
  /** Where the tickets come from: a Jira board or a GitHub Project (v2). */
  tracker: TrackerKind;
  jiraBoardId: number | null;
  jiraBoardName: string;
  githubProjectId: string | null;
  githubProjectTitle: string;
  githubProjectUrl: string;
  /** Name of the selected board / GitHub Project ("" = none selected). */
  boardName: string;
  onlyMyTickets: boolean;
  /** Ordered; the first repository is the default target for new specs. */
  repositories: ProjectRepositoryView[];
  changeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectInput {
  name?: string;
  workspace?: string;
  tracker?: string;
  jiraBoardId?: number | null;
  jiraBoardName?: string | null;
  githubProjectId?: string | null;
  githubProjectTitle?: string | null;
  githubProjectUrl?: string | null;
  onlyMyTickets?: boolean;
  /** Replaces the full repository list (order = priority). */
  repositories?: { provider?: ScmKind; fullName: string; baseBranch?: string; setupCommand?: string | null; checkCommands?: string | null }[];
}

type ProjectWithRepos = Project & { repositories: ProjectRepository[]; _count?: { changes: number } };

const GITHUB_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITLAB_RE = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/;

function toView(p: ProjectWithRepos): ProjectView {
  const tracker: TrackerKind = isTrackerKind(p.tracker) ? p.tracker : "jira";
  return {
    id: p.id,
    name: p.name,
    workspace: workspaceOf(p.workspace),
    tracker,
    jiraBoardId: p.jiraBoardId,
    jiraBoardName: p.jiraBoardName ?? "",
    githubProjectId: p.githubProjectId ?? null,
    githubProjectTitle: p.githubProjectTitle ?? "",
    githubProjectUrl: p.githubProjectUrl ?? "",
    boardName: tracker === "github" ? (p.githubProjectId ? p.githubProjectTitle || "GitHub Project" : "") : p.jiraBoardId ? p.jiraBoardName || `Board #${p.jiraBoardId}` : "",
    onlyMyTickets: p.onlyMyTickets,
    repositories: [...p.repositories]
      .sort((a, b) => a.position - b.position)
      .map((r) => ({
        provider: (isScmKind(r.provider) ? r.provider : "github") as ScmKind,
        fullName: r.fullName,
        baseBranch: r.baseBranch,
        setupCommand: r.setupCommand ?? "",
        checkCommands: r.checkCommands ?? "",
      })),
    changeCount: p._count?.changes ?? 0,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

const include = { repositories: true, _count: { select: { changes: true } } } as const;

/** All projects, or only those of one workspace. */
export async function listProjects(workspace?: WorkspaceId): Promise<ProjectView[]> {
  const rows = await db.project.findMany({ where: workspace ? { workspace } : undefined, include, orderBy: { createdAt: "asc" } });
  return rows.map(toView);
}

export async function getProject(id: string): Promise<ProjectView> {
  const row = await db.project.findUnique({ where: { id }, include });
  if (!row) throw new AppError("Project not found.", 404, "PROJECT_NOT_FOUND");
  return toView(row);
}

function normalizeRepositories(input: NonNullable<ProjectInput["repositories"]>) {
  const seen = new Set<string>();
  const out: { provider: ScmKind; fullName: string; baseBranch: string; setupCommand: string | null; checkCommands: string | null }[] = [];
  for (const r of input) {
    const provider: ScmKind = r.provider === undefined ? "github" : isScmKind(r.provider) ? r.provider : (() => {
      throw new AppError(`Unknown repository provider "${r.provider}".`);
    })();
    const fullName = normalizeRepoPath(r.fullName ?? "");
    if (!fullName) continue;
    if (!(provider === "gitlab" ? GITLAB_RE : GITHUB_RE).test(fullName)) {
      throw new AppError(
        provider === "gitlab"
          ? `Invalid GitLab project "${r.fullName}" – expected group/(subgroup/)project.`
          : `Invalid GitHub repository "${r.fullName}" – expected owner/repo.`,
      );
    }
    const key = `${provider}:${fullName.toLowerCase()}`;
    if (seen.has(key)) throw new AppError(`${SCM_LABEL[provider]} repository ${fullName} is listed twice.`);
    seen.add(key);
    const checkCommands = (r.checkCommands ?? "").trim();
    if (checkCommands.length > 4000) throw new AppError(`The check commands of ${fullName} are too long.`);
    out.push({
      provider,
      fullName,
      baseBranch: (r.baseBranch ?? "").trim() || "main",
      setupCommand: (r.setupCommand ?? "").trim().slice(0, 1000) || null,
      checkCommands: checkCommands || null,
    });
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
  if (input.workspace !== undefined) {
    if (!isWorkspaceId(input.workspace)) throw new AppError(`Unknown workspace "${input.workspace}".`);
    data.workspace = input.workspace;
  }
  if (input.jiraBoardId !== undefined) data.jiraBoardId = input.jiraBoardId === null ? null : Number(input.jiraBoardId) || null;
  if (input.jiraBoardName !== undefined) data.jiraBoardName = input.jiraBoardName?.trim() || null;
  if (input.tracker !== undefined) {
    if (!isTrackerKind(input.tracker)) throw new AppError(`Unknown ticket source "${input.tracker}".`);
    data.tracker = input.tracker;
  }
  if (input.githubProjectId !== undefined) {
    const id = input.githubProjectId?.trim() || null;
    if (id && !/^[A-Za-z0-9_=-]+$/.test(id)) throw new AppError("Invalid GitHub Project id.");
    data.githubProjectId = id;
  }
  if (input.githubProjectTitle !== undefined) data.githubProjectTitle = input.githubProjectTitle?.trim().slice(0, 200) || null;
  if (input.githubProjectUrl !== undefined) data.githubProjectUrl = input.githubProjectUrl?.trim().slice(0, 500) || null;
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
export function pickRepository(p: ProjectView, key?: Partial<RepoKey> | null): ProjectRepositoryView {
  if (!p.repositories.length) throw new ConfigError(`Project “${p.name}” has no repository. Add one under Projects.`);
  if (!key?.fullName) return p.repositories[0];
  const name = key.fullName.toLowerCase();
  const r = p.repositories.find((x) => x.fullName.toLowerCase() === name && (!key.provider || x.provider === key.provider));
  if (!r) throw new AppError(`Repository ${key.fullName} is not part of project “${p.name}”.`, 400);
  return r;
}
