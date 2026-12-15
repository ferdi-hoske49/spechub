import "server-only";
import { db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { trackerForProject } from "@/lib/tickets/tracker";
import { errorMessage } from "@/lib/errors";
import {
  detectExisting,
  ensureRepoSnapshot,
  isScmKind,
  publishBranch,
  readRemoteDirectory,
  repoKeyOf,
  requireBranchHead,
  scmFor,
  SCM_LABEL,
  type ExistingDetection,
  type PullRequestInfo,
  type RepoKey,
  type ScmKind,
} from "@/lib/scm";
import { removeSandbox, type ValidationResult } from "@/lib/openspec/cli";
import { openspecSetupFiles } from "@/lib/openspec/schema";
import { getLlmConfig } from "@/lib/settings";
import { getProject, pickRepository } from "@/lib/projects";
import { runRegistry } from "@/lib/agent/events";
import { combineValidation, executeRun, validateChangeRepos } from "@/lib/agent/runtime";
import { syncJiraStatusLater } from "@/lib/jira/sync";
import { removeWorkspace } from "@/lib/impl/workspace";
import { artifactRepoKeys, listArtifacts, undoRun, writeArtifact } from "./artifacts";
import { repoTasks } from "@/lib/local/repos";
import { changeRepoKey, changeRepoRef, ensureChangeRepo, listChangeRepos, pruneChangeRepos, specRepos } from "./repos";
import type { ChangeRepoView, RepoScope, SpecChangeView } from "./types";

/* ------------------------------------------------------------------ */
/* Naming                                                              */
/* ------------------------------------------------------------------ */

const STOP_WORDS = new Set(["a", "an", "the", "and", "or", "for", "to", "of", "in", "on", "with", "der", "die", "das", "und", "oder", "für", "fuer", "mit", "von", "zu", "im", "ein", "eine"]);

export function slugify(text: string, maxWords = 5, maxLen = 40): string {
  const words = text
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w && !STOP_WORDS.has(w));
  let slug = "";
  for (const w of words.slice(0, maxWords)) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > maxLen) break;
    slug = next;
  }
  return slug;
}

export function deriveChangeId(issueKey: string, summary: string): string {
  const key = issueKey.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const slug = slugify(summary);
  return slug ? `${key}-${slug}` : key;
}

export function deriveBranchName(issueKey: string, changeId: string): string {
  const keyPrefix = issueKey.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const slug = changeId.startsWith(keyPrefix) ? changeId.slice(keyPrefix.length).replace(/^-/, "") : changeId;
  return `feature/${issueKey.toUpperCase()}${slug ? `-${slug}` : ""}`;
}

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

function changeProvider(change: { repoProvider: string }): ScmKind {
  return isScmKind(change.repoProvider) ? change.repoProvider : "github";
}

/** Marks runs that were interrupted (e.g. by a server restart) as failed. */
async function recoverStale(change: { id: string; status: string }) {
  if (change.status !== "GENERATING" || runRegistry.isActive(change.id)) return false;
  const artifacts = await listArtifacts(change.id);
  await db.agentRun.updateMany({
    where: { specChangeId: change.id, status: "RUNNING" },
    data: { status: "FAILED", error: "Interrupted (server restarted).", finishedAt: new Date() },
  });
  await db.specChange.update({
    where: { id: change.id },
    data: { status: artifacts.length ? "DRAFT" : "ERROR", error: "The last agent run was interrupted (server restarted)." },
  });
  return true;
}

export async function findChange(projectId: string, issueKey: string) {
  const change = await db.specChange.findUnique({ where: { projectId_issueKey: { projectId, issueKey: issueKey.toUpperCase() } } });
  if (change && (await recoverStale(change))) {
    return db.specChange.findUnique({ where: { id: change.id } });
  }
  return change;
}

export async function getChangeView(projectId: string, issueKey: string): Promise<SpecChangeView | null> {
  const change = await findChange(projectId, issueKey);
  if (!change) return null;
  const primary: RepoKey = { provider: changeProvider(change), fullName: change.repository };
  const [artifacts, runs, rows] = await Promise.all([
    listArtifacts(change.id),
    db.agentRun.findMany({ where: { specChangeId: change.id }, orderBy: { startedAt: "desc" }, take: 15 }),
    listChangeRepos(change.id, primary),
  ]);
  const lastRunChanges = change.lastRunId ? (runs.find((r) => r.id === change.lastRunId)?.changesJson ?? null) : null;
  const nameOfKey = (key: string) => rows.find((r) => changeRepoKey(r) === key)?.fullName ?? key.slice(key.indexOf(":") + 1);
  const repoViews: ChangeRepoView[] = [];
  for (const r of rows) {
    const key = changeRepoKey(r);
    const count = artifacts.filter((a) => a.repoKey === key).length;
    if (!count && !r.branch) continue;
    repoViews.push({
      key,
      provider: changeRepoRef(r).provider,
      fullName: r.fullName,
      baseBranch: r.baseBranch,
      primary: key === repoKeyOf(primary),
      artifactCount: count,
      valid: r.valid,
      validation: r.validationJson ? (JSON.parse(r.validationJson) as ValidationResult) : null,
      branch: r.branch,
      branchUrl: r.branchUrl,
      plannedBranch: r.branch ?? deriveBranchName(change.issueKey, change.changeId),
      publishedCommitSha: r.publishedCommitSha,
      publishedAt: r.publishedAt?.toISOString() ?? null,
      mrUrl: r.mrUrl,
      mrNumber: r.mrNumber,
    });
  }
  const active = runRegistry.isActive(change.id);
  const runningRun = active ? runs.find((r) => r.status === "RUNNING") : undefined;
  return {
    id: change.id,
    projectId: change.projectId,
    issueKey: change.issueKey,
    jiraIssueId: change.jiraIssueId,
    changeId: change.changeId,
    status: change.status as SpecChangeView["status"],
    repoScope: (change.repoScope === "auto" ? "auto" : "single") as RepoScope,
    repoProvider: changeProvider(change),
    repository: change.repository,
    baseBranch: change.baseBranch,
    baseCommitSha: change.baseCommitSha,
    branch: change.branch,
    branchUrl: change.branchUrl,
    plannedBranch: change.branch ?? deriveBranchName(change.issueKey, change.changeId),
    publishedCommitSha: change.publishedCommitSha,
    publishedAt: change.publishedAt?.toISOString() ?? null,
    error: change.error,
    valid: change.valid,
    validation: change.validationJson ? (JSON.parse(change.validationJson) as ValidationResult) : null,
    canUndo: !!change.lastRunId && change.status !== "PUBLISHED" && change.status !== "GENERATING",
    running: active,
    runningKind: (runningRun?.kind as SpecChangeView["runningKind"]) ?? (active ? "GENERATE" : null),
    lastRunChanges: lastRunChanges ? JSON.parse(lastRunChanges) : [],
    artifacts: artifacts.map((a) => ({
      repoKey: a.repoKey,
      repository: nameOfKey(a.repoKey),
      filePath: a.filePath,
      content: a.content,
      previousContent: a.lastRunId === change.lastRunId ? a.previousContent : null,
      changedInLastRun: !!change.lastRunId && a.lastRunId === change.lastRunId,
      updatedAt: a.updatedAt.toISOString(),
    })),
    repos: repoViews,
    runs: runs.map((r) => ({
      id: r.id,
      kind: r.kind as "GENERATE" | "REFINE",
      instruction: r.instruction,
      status: r.status,
      summary: r.summary,
      error: r.error,
      model: r.model,
      costUsd: r.costUsd,
      changes: r.changesJson ? JSON.parse(r.changesJson) : [],
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
    })),
    createdAt: change.createdAt.toISOString(),
    updatedAt: change.updatedAt.toISOString(),
  };
}

export async function listChangeSummaries(projectId: string) {
  const changes = await db.specChange.findMany({ where: { projectId }, orderBy: { updatedAt: "desc" } });
  const result = [];
  for (const c of changes) {
    const current = (await recoverStale(c)) ? ((await db.specChange.findUnique({ where: { id: c.id } })) ?? c) : c;
    result.push({
      issueKey: current.issueKey,
      status: current.status,
      changeId: current.changeId,
      repoProvider: changeProvider(current),
      repository: current.repository,
      repoCount: (await artifactRepoKeys(current.id)).length,
      valid: current.valid,
      branchUrl: current.branchUrl,
    });
  }
  return result;
}

/** Changes of a project with their repositories and run state – input of the pipeline overview. */
export async function listChangesForOverview(projectId: string) {
  const changes = await db.specChange.findMany({ where: { projectId }, include: { repos: true }, orderBy: { updatedAt: "desc" } });
  return Promise.all(
    changes.map(async (c) => {
      const current = (await recoverStale(c)) ? ((await db.specChange.findUnique({ where: { id: c.id }, include: { repos: true } })) ?? c) : c;
      return { ...current, running: runRegistry.isActive(current.id) };
    }),
  );
}

/** Scans all repositories of the project for specs / branches that belong to the ticket. */
export async function detectExistingForTicket(projectId: string, issueKey: string): Promise<ExistingDetection> {
  const project = await getProject(projectId);
  const results = await Promise.all(
    project.repositories.map(async (r) => {
      try {
        const scm = await scmFor(r.provider);
        return { ...(await detectExisting(scm, r.fullName, r.baseBranch, issueKey.toUpperCase())), error: null };
      } catch (err) {
        return { specs: [], branches: [], error: `${r.fullName}: ${(err as Error).message}` };
      }
    }),
  );
  const errors = results.map((r) => r.error).filter((e): e is string => !!e);
  if (errors.length && errors.length === results.length) throw new AppError(errors.join("\n"), 502);
  return {
    specs: results.flatMap((r) => r.specs),
    branches: results.flatMap((r) => r.branches),
    errors,
  };
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

async function startRun(specChangeId: string, kind: "GENERATE" | "REFINE", instruction?: string) {
  if (runRegistry.isActive(specChangeId)) throw new AppError("An agent run is already in progress for this ticket.", 409);
  const run = await db.agentRun.create({ data: { specChangeId, kind, instruction: instruction ?? null } });
  const controller = new AbortController();
  runRegistry.start(specChangeId, run.id, () => controller.abort());
  await db.specChange.update({ where: { id: specChangeId }, data: { status: "GENERATING", error: null } });
  // Fire and forget – the single long-lived Node process executes the run in the background.
  void executeRun({ specChangeId, runId: run.id, kind, instruction, signal: controller.signal });
  return run.id;
}

/**
 * Starts the spec generation. `repository` = primary target; `scope` "auto" lets the agent write a change into every
 * project repository that needs code changes (the primary one is the default), "single" only into the primary repository.
 */
export async function startGeneration(projectId: string, issueKey: string, repository?: Partial<RepoKey> | null, scope?: RepoScope) {
  const key = issueKey.toUpperCase();
  await getLlmConfig(); // fail fast when the LLM is not configured
  const project = await getProject(projectId);
  const existing = await findChange(projectId, key);
  // Retrying a failed run keeps its target repository unless another one is chosen explicitly.
  const target = pickRepository(project, repository?.fullName ? repository : existing ? { provider: changeProvider(existing), fullName: existing.repository } : null);
  const repoScope: RepoScope = project.repositories.length < 2 ? "single" : (scope ?? (existing?.repoScope as RepoScope | undefined) ?? "auto");

  if (existing) {
    if (runRegistry.isActive(existing.id)) throw new AppError("An agent run is already in progress for this ticket.", 409);
    if (existing.status === "PUBLISHED") throw new AppError("Specs for this ticket are already published.", 409);
    const artifacts = await listArtifacts(existing.id);
    if (existing.status === "DRAFT" && artifacts.length) {
      throw new AppError("A draft already exists. Use 'Update Specs' to refine it or discard it first.", 409);
    }
    const repoChanged = existing.repository !== target.fullName || changeProvider(existing) !== target.provider;
    if (repoChanged && artifacts.length) throw new AppError("The draft belongs to another repository. Discard it first to switch the repository.", 409);
    await db.specChange.update({
      where: { id: existing.id },
      data: { repoProvider: target.provider, repository: target.fullName, baseBranch: target.baseBranch, repoScope, ...(repoChanged ? { baseCommitSha: null } : {}) },
    });
    if (repoChanged) await db.changeRepo.deleteMany({ where: { specChangeId: existing.id, branch: null } });
    return startRun(existing.id, "GENERATE");
  }

  const jira = await trackerForProject(projectId);
  const ticket = await jira.getIssue(key);
  const change = await db.specChange.create({
    data: {
      projectId,
      jiraIssueId: ticket.id,
      issueKey: ticket.key.toUpperCase(),
      changeId: deriveChangeId(ticket.key, ticket.summary),
      status: "GENERATING",
      repoProvider: target.provider,
      repository: target.fullName,
      repoScope,
      baseBranch: target.baseBranch,
    },
  });
  return startRun(change.id, "GENERATE");
}

async function requireDraft(projectId: string, issueKey: string) {
  const change = await findChange(projectId, issueKey);
  if (!change) throw new AppError("No specs exist for this ticket yet.", 404);
  if (runRegistry.isActive(change.id)) throw new AppError("An agent run is already in progress for this ticket.", 409);
  return change;
}

export async function startRefinement(projectId: string, issueKey: string, instruction: string) {
  const text = instruction.trim();
  if (!text) throw new AppError("Please describe the change you want.");
  if (text.length > 10_000) throw new AppError("The change request is too long (max 10,000 characters).");
  await getLlmConfig();
  const change = await requireDraft(projectId, issueKey);
  if (change.status !== "DRAFT") throw new AppError(`Specs can only be refined in status DRAFT (current: ${change.status}).`, 409);
  return startRun(change.id, "REFINE", text);
}

export function cancelRun(specChangeId: string) {
  return runRegistry.abort(specChangeId);
}

/** Validates the draft in every repository that has artifacts (against the snapshot the specs were written for). */
export async function validateChange(projectId: string, issueKey: string): Promise<ValidationResult> {
  const change = await requireDraft(projectId, issueKey);
  const rows = await specRepos(change.id);
  const repos = [];
  for (const r of rows) {
    let repoDir: string | null = null;
    if (r.baseCommitSha) {
      try {
        repoDir = await ensureRepoSnapshot(await scmFor(changeRepoRef(r).provider), r.fullName, r.baseCommitSha);
      } catch {
        repoDir = null;
      }
    }
    repos.push({ key: changeRepoKey(r), name: r.fullName, repoDir });
  }
  const v = combineValidation((await validateChangeRepos(change, repos)).repos);
  if (change.status !== "PUBLISHED") {
    await db.specChange.update({
      where: { id: change.id },
      data: {
        validationJson: JSON.stringify(v),
        valid: v.valid,
        error: v.valid && change.error?.startsWith("OpenSpec validation") ? null : change.error,
      },
    });
  }
  return v;
}

export async function undoLastRun(projectId: string, issueKey: string) {
  const change = await requireDraft(projectId, issueKey);
  if (!change.lastRunId) throw new AppError("There is nothing to undo.", 409);
  if (change.status === "PUBLISHED") throw new AppError("Published specs cannot be undone.", 409);
  await undoRun(change.id, change.lastRunId);
  await db.agentRun.update({ where: { id: change.lastRunId }, data: { status: "UNDONE" } });
  await pruneChangeRepos(change.id);
  const remaining = await listArtifacts(change.id);
  if (!remaining.length) {
    await db.specChange.delete({ where: { id: change.id } });
    await removeSandbox(change.id);
    return { deleted: true };
  }
  await db.specChange.update({ where: { id: change.id }, data: { lastRunId: null, status: "DRAFT", error: null } });
  await validateChange(projectId, issueKey).catch(() => null);
  return { deleted: false };
}

export async function discardChange(projectId: string, issueKey: string) {
  const change = await requireDraft(projectId, issueKey);
  await db.specChange.delete({ where: { id: change.id } });
  await removeSandbox(change.id);
  await removeWorkspace(change.id);
}

/** Creates one feature branch per repository that has specs (each with a single commit; never overwrites). */
export async function publishChange(projectId: string, issueKey: string) {
  const change = await requireDraft(projectId, issueKey);
  if (change.status !== "DRAFT") throw new AppError(`Only drafts can be published (current: ${change.status}).`, 409);

  const validation = await validateChange(projectId, issueKey);
  if (!validation.valid) {
    throw new AppError(
      `OpenSpec validation failed – fix the specs before creating the branch:\n${validation.issues
        .filter((i) => i.level === "ERROR")
        .map((i) => `• ${i.path ? i.path + ": " : ""}${i.message}`)
        .join("\n")}`,
      422,
      "INVALID_SPECS",
    );
  }

  const primary: RepoKey = { provider: changeProvider(change), fullName: change.repository };
  const rows = await specRepos(change.id, primary);
  if (!rows.length) throw new AppError("The draft has no artifacts.", 409);
  const branch = deriveBranchName(change.issueKey, change.changeId);
  const multi = rows.length > 1;
  const errors: string[] = [];
  const results: { repository: string; branch: string; branchUrl: string }[] = [];
  for (const r of rows) {
    if (r.branch) {
      results.push({ repository: r.fullName, branch: r.branch, branchUrl: r.branchUrl ?? "" });
      continue; // published in an earlier (partially failed) attempt
    }
    try {
      const scm = await scmFor(changeRepoRef(r).provider);
      const artifacts = await listArtifacts(change.id, changeRepoKey(r));
      const files = artifacts.map((a) => ({ path: `openspec/changes/${change.changeId}/${a.filePath}`, content: a.content }));
      const changeMeta = artifacts.find((a) => a.filePath === ".openspec.yaml")?.content ?? null;
      const siblings = rows.filter((x) => x !== r).map((x) => x.fullName);
      const result = await publishBranch(scm, r.fullName, {
        baseBranch: r.baseBranch || "main",
        branch,
        message: `docs(spec): add OpenSpec for ${change.issueKey}\n\nOpenSpec change: openspec/changes/${change.changeId}${siblings.length ? `\nRelated changes: ${siblings.join(", ")}` : ""}\nGenerated with SpecHub.`,
        files,
        // config.yaml, .openspec.yaml and SpecHub's OpenSpec schema, as far as the repository lacks them
        setupFiles: (read) => openspecSetupFiles({ changeId: change.changeId, changeMeta, read }),
      });
      await db.changeRepo.update({
        where: { id: r.id },
        data: { branch: result.branch, branchUrl: result.branchUrl, publishedCommitSha: result.commitSha, publishedAt: new Date() },
      });
      results.push({ repository: r.fullName, branch: result.branch, branchUrl: result.branchUrl });
    } catch (err) {
      errors.push(`${multi ? `${r.fullName}: ` : ""}${errorMessage(err)}`);
    }
  }
  const primaryResult = results.find((x) => x.repository === change.repository) ?? results[0];
  if (errors.length) {
    if (primaryResult) await db.specChange.update({ where: { id: change.id }, data: { branch: primaryResult.branch, branchUrl: primaryResult.branchUrl } });
    throw new AppError(
      results.length ? `Branches created in ${results.map((x) => x.repository).join(", ")}, but failed for:\n${errors.join("\n")}\nFix the problem and click “Create Branch” again.` : errors.join("\n"),
      errors.length === 1 && /already exists/.test(errors[0]) ? 409 : 502,
    );
  }
  const primaryRow = await db.changeRepo.findFirst({ where: { specChangeId: change.id, provider: primary.provider, fullName: primary.fullName } });
  await db.specChange.update({
    where: { id: change.id },
    data: {
      status: "PUBLISHED",
      branch: primaryResult.branch,
      branchUrl: primaryResult.branchUrl,
      publishedCommitSha: primaryRow?.publishedCommitSha ?? null,
      publishedAt: new Date(),
      lastRunId: null,
      error: null,
    },
  });
  syncJiraStatusLater(change.id, "inprogress"); // specs are published → the ticket is in Implement
  return { branch: primaryResult.branch, branchUrl: primaryResult.branchUrl, branches: results };
}

/** Imports specs that already exist in the repository (base branch or a ticket branch). */
export async function importExisting(
  projectId: string,
  issueKey: string,
  source: { provider?: ScmKind | null; repository?: string | null; ref: string; path: string },
) {
  const key = issueKey.toUpperCase();
  const existing = await findChange(projectId, key);
  if (existing) throw new AppError("This ticket already has specs in SpecHub. Discard them first.", 409);

  const target = pickRepository(await getProject(projectId), { provider: source.provider ?? undefined, fullName: source.repository ?? undefined });
  if (!/^openspec\/changes\/(archive\/)?[^/]+$/.test(source.path)) throw new AppError("Invalid spec path.");
  if (source.ref !== target.baseBranch) {
    // Specs on a ticket branch: the work is under way – adopt the branch (and its pull/merge request) as a published change.
    const scm = await scmFor(target.provider);
    const pr = await scm.findPullRequest(target.fullName, source.ref, { anyState: true }).catch(() => null);
    return createAdoptedChange(projectId, key, [{ repo: target, branch: source.ref, specPath: source.path, mr: pr }]);
  }

  const scm = await scmFor(target.provider);
  const { files, headSha } = await readRemoteDirectory(scm, target.fullName, source.ref, source.path);
  if (!files.length) throw new AppError(`No files found in ${source.path}@${source.ref}.`, 404);

  const jira = await trackerForProject(projectId);
  const ticket = await jira.getIssue(key);
  const folder = source.path.split("/").pop()!;
  const change = await db.specChange.create({
    data: {
      projectId,
      jiraIssueId: ticket.id,
      issueKey: key,
      changeId: folder.replace(/^\d{4}-\d{2}-\d{2}-/, ""),
      status: "DRAFT",
      repoProvider: target.provider,
      repository: target.fullName,
      baseBranch: target.baseBranch,
      baseCommitSha: headSha,
    },
  });
  await ensureChangeRepo(change.id, { provider: target.provider, fullName: target.fullName, baseBranch: target.baseBranch, baseCommitSha: headSha });
  const repoKey = repoKeyOf(target);
  for (const f of files) {
    if (f.path.endsWith(".md") || f.path === ".openspec.yaml") await writeArtifact(change.id, repoKey, null, f.path, f.content);
  }
  await validateChange(projectId, key).catch(() => null);
  return change.id;
}

/** One repository of a ticket whose work started outside SpecHub: its ticket branch, the specs on it (if any) and its pull/merge request. */
interface AdoptPick {
  repo: RepoKey & { baseBranch: string };
  branch: string;
  /** openspec/changes/<id> on the branch; null = the branch carries no specs of the ticket. */
  specPath: string | null;
  mr: PullRequestInfo | null;
}

/**
 * Records work that was started outside SpecHub as a published change: one feature branch per repository (with the specs found on
 * it and its open or merged pull/merge request). The first pick with specs is the primary repository; its folder names the change.
 */
async function createAdoptedChange(projectId: string, issueKey: string, picks: AdoptPick[]): Promise<string> {
  const primary = picks.find((p) => p.specPath);
  if (!primary) throw new AppError("No OpenSpec change found on the ticket branches.", 404);
  const changeId = primary.specPath!.split("/").pop()!.replace(/^\d{4}-\d{2}-\d{2}-/, "");

  const loaded = await Promise.all(
    picks.map(async (p) => {
      const scm = await scmFor(p.repo.provider);
      const head = await requireBranchHead(scm, p.repo.fullName, p.branch);
      // Only the change of the primary folder is tracked (tasks, MR description); other repositories need the same folder name.
      const sameChange = p.specPath && p.specPath.split("/").pop()!.replace(/^\d{4}-\d{2}-\d{2}-/, "") === changeId;
      const files = sameChange ? (await readRemoteDirectory(scm, p.repo.fullName, p.branch, p.specPath!)).files : [];
      const { webUrl } = await scm.getRepo(p.repo.fullName);
      return { ...p, head, files, branchUrl: scm.treeUrl(webUrl, p.branch) };
    }),
  );
  const main = loaded.find((l) => l.files.length);
  if (!main) throw new AppError(`No files found in ${primary.specPath}@${primary.branch}.`, 404);

  const ticket = await (await trackerForProject(projectId)).getIssue(issueKey);
  const now = new Date();
  const change = await db.specChange.create({
    data: {
      projectId,
      jiraIssueId: ticket.id,
      issueKey,
      changeId,
      status: "PUBLISHED",
      repoProvider: main.repo.provider,
      repository: main.repo.fullName,
      baseBranch: main.repo.baseBranch,
      branch: main.branch,
      branchUrl: main.branchUrl,
      publishedCommitSha: main.head,
      publishedAt: now,
    },
  });
  for (const l of loaded) {
    const row = await ensureChangeRepo(change.id, { provider: l.repo.provider, fullName: l.repo.fullName, baseBranch: l.repo.baseBranch });
    await db.changeRepo.update({
      where: { id: row.id },
      data: { branch: l.branch, branchUrl: l.branchUrl, publishedCommitSha: l.head, publishedAt: now, mrUrl: l.mr?.url ?? null, mrNumber: l.mr?.number ?? null },
    });
    const repoKey = repoKeyOf(l.repo);
    for (const f of l.files) {
      if (f.path.endsWith(".md") || f.path === ".openspec.yaml") await writeArtifact(change.id, repoKey, null, f.path, f.content);
    }
  }
  return change.id;
}

export type AdoptResult =
  | { adopted: true; id: string; changeId: string; branches: { repository: string; branch: string; mr: string | null }[] }
  | { adopted: false; reason: "exists" | "nothing" | "no-specs" | "ambiguous"; message: string };

/**
 * Takes over a ticket that was started without SpecHub: finds its branches (ticket key in the name) in all project repositories,
 * the OpenSpec change on them and their pull/merge requests, and records it as a published change – the overview then places it
 * by task progress and pull/merge request like any other change. Never writes to the repositories.
 */
export async function adoptExisting(projectId: string, issueKey: string): Promise<AdoptResult> {
  const key = issueKey.toUpperCase();
  if (await findChange(projectId, key)) return { adopted: false, reason: "exists", message: "This ticket already has specs in SpecHub." };
  const project = await getProject(projectId);
  const detection = await detectExistingForTicket(projectId, key);
  if (!detection.branches.length) return { adopted: false, reason: "nothing", message: `No branch with ${key} in its name in the project repositories.` };

  const picks: AdoptPick[] = [];
  for (const r of project.repositories) {
    const branches = detection.branches.filter((b) => b.provider === r.provider && b.repository === r.fullName);
    if (!branches.length) continue;
    const withSpecs = (b: (typeof branches)[number]) => detection.specs.filter((s) => s.source === "branch" && !s.archived && s.provider === b.provider && s.repository === b.repository && s.ref === b.name);
    // Prefer the branch with specs, then the one with an open / merged request.
    const ranked = [...branches].sort((a, b) => Number(!!withSpecs(b).length) - Number(!!withSpecs(a).length) || Number(!!b.mr) - Number(!!a.mr));
    const b = ranked[0];
    const specs = withSpecs(b);
    // Several new changes on one branch: the one named after the ticket, else it is not clear which one to follow.
    const named = specs.filter((s) => s.matchedBy === "name");
    const spec = specs.length === 1 ? specs[0] : named.length === 1 ? named[0] : null;
    if (specs.length > 1 && !spec) {
      return { adopted: false, reason: "ambiguous", message: `${b.name} in ${r.fullName} carries ${specs.length} OpenSpec changes (${specs.map((s) => s.changeId).join(", ")}) – import the right one by hand.` };
    }
    picks.push({
      repo: { provider: r.provider, fullName: r.fullName, baseBranch: r.baseBranch },
      branch: b.name,
      specPath: spec?.path ?? null,
      mr: b.mr ? { number: b.mr.number, url: b.mr.url, draft: b.mr.draft, state: b.mr.state } : null,
    });
  }
  if (!picks.some((p) => p.specPath)) {
    return { adopted: false, reason: "no-specs", message: `${picks.map((p) => p.branch).join(", ")} ha${picks.length === 1 ? "s" : "ve"} no OpenSpec change.` };
  }
  const id = await createAdoptedChange(projectId, key, picks);
  const change = await db.specChange.findUniqueOrThrow({ where: { id } });
  return {
    adopted: true,
    id,
    changeId: change.changeId,
    branches: picks.map((p) => ({ repository: p.repo.fullName, branch: p.branch, mr: p.mr?.url ?? null })),
  };
}

/* ------------------------------------------------------------------ */
/* Implementation stage                                                */
/* ------------------------------------------------------------------ */

async function requirePublished(projectId: string, issueKey: string) {
  const change = await requireDraft(projectId, issueKey);
  const rows = (await specRepos(change.id)).filter((r) => r.branch);
  if (!rows.length) throw new AppError("Create the feature branch first – the implementation works on the published branch.", 409);
  return { change, rows };
}

/** Opens a draft pull/merge request per repository (or returns the existing one). */
export async function createMergeRequests(projectId: string, issueKey: string) {
  const { change, rows } = await requirePublished(projectId, issueKey);
  const jira = await trackerForProject(projectId).catch(() => null);
  const ticket = jira ? await jira.getIssue(change.issueKey).catch(() => null) : null;
  const out: { repository: string; url: string; number: number; created: boolean }[] = [];
  for (const row of rows) {
    const scm = await scmFor(changeRepoRef(row).provider);
    let pr = await scm.findPullRequest(row.fullName, row.branch!);
    let created = false;
    if (!pr) {
      const proposal = (await listArtifacts(change.id, changeRepoKey(row))).find((a) => a.filePath === "proposal.md")?.content ?? "";
      const why = proposal.match(/##\s+Why\s*\n([\s\S]*?)(\n##\s|$)/)?.[1]?.trim();
      const what = proposal.match(/##\s+What Changes\s*\n([\s\S]*?)(\n##\s|$)/)?.[1]?.trim();
      const tasks = await repoTasks({ provider: changeRepoRef(row).provider, fullName: row.fullName, branch: row.branch!, changeId: change.changeId }).catch(() => null);
      const siblings = rows.filter((x) => x !== row).map((x) => `- ${SCM_LABEL[changeRepoRef(x).provider]} ${x.fullName} (${x.branch})`);
      const source = jira?.kind === "github" ? "Issue" : "Jira";
      // A GitHub issue is closed by the pull request when it is the only one of the ticket (the project's workflow then sets Done).
      const issueNumber = ticket?.tracker === "github" && ticket.repository ? ticket.url.match(/\/issues\/(\d+)/)?.[1] : null;
      const closes = issueNumber && rows.length === 1 && changeRepoRef(row).provider === "github" ? `Closes ${ticket!.repository}#${issueNumber}` : "";
      const body = [
        ticket ? `${source}: [${ticket.key}](${ticket.url}) – ${ticket.summary}` : `${source}: ${change.issueKey}`,
        closes,
        `OpenSpec change: \`openspec/changes/${change.changeId}/\``,
        why ? `\n## Why\n${why}` : "",
        what ? `\n## What changes\n${what}` : "",
        siblings.length ? `\n## Related changes\n${siblings.join("\n")}` : "",
        tasks?.total ? `\nTasks: ${tasks.complete}/${tasks.total} done` : "",
        "\n---\nOpened via SpecHub.",
      ]
        .filter(Boolean)
        .join("\n");
      pr = await scm.createPullRequest(row.fullName, {
        branch: row.branch!,
        baseBranch: row.baseBranch,
        title: `${change.issueKey}: ${ticket?.summary ?? change.changeId}`,
        body,
        draft: true,
      });
      created = true;
    }
    await db.changeRepo.update({ where: { id: row.id }, data: { mrUrl: pr.url, mrNumber: pr.number } });
    out.push({ repository: row.fullName, url: pr.url, number: pr.number, created });
  }
  return { mergeRequests: out };
}
