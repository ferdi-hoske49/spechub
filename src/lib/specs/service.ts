import "server-only";
import { db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { JiraClient } from "@/lib/jira/client";
import { detectExisting, ensureRepoSnapshot, isScmKind, publishBranch, readRemoteDirectory, scmFor, type ExistingDetection, type RepoKey, type ScmKind } from "@/lib/scm";
import { DEFAULT_OPENSPEC_CONFIG, defaultChangeMeta, materializeSandbox, removeSandbox, validateInSandbox, type ValidationResult } from "@/lib/openspec/cli";
import { getLlmConfig } from "@/lib/settings";
import { getProject, pickRepository } from "@/lib/projects";
import { runRegistry } from "@/lib/agent/events";
import { executeRun } from "@/lib/agent/runtime";
import { listArtifacts, undoRun, writeArtifact } from "./artifacts";
import type { SpecChangeView } from "./types";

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
  const [artifacts, runs] = await Promise.all([
    listArtifacts(change.id),
    db.agentRun.findMany({ where: { specChangeId: change.id }, orderBy: { startedAt: "desc" }, take: 10 }),
  ]);
  const lastRunChanges = change.lastRunId ? (runs.find((r) => r.id === change.lastRunId)?.changesJson ?? null) : null;
  return {
    id: change.id,
    projectId: change.projectId,
    issueKey: change.issueKey,
    jiraIssueId: change.jiraIssueId,
    changeId: change.changeId,
    status: change.status as SpecChangeView["status"],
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
    running: runRegistry.isActive(change.id),
    lastRunChanges: lastRunChanges ? JSON.parse(lastRunChanges) : [],
    artifacts: artifacts.map((a) => ({
      filePath: a.filePath,
      content: a.content,
      previousContent: a.lastRunId === change.lastRunId ? a.previousContent : null,
      changedInLastRun: !!change.lastRunId && a.lastRunId === change.lastRunId,
      updatedAt: a.updatedAt.toISOString(),
    })),
    runs: runs.map((r) => ({
      id: r.id,
      kind: r.kind as "GENERATE" | "REFINE",
      instruction: r.instruction,
      status: r.status,
      summary: r.summary,
      error: r.error,
      model: r.model,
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
      valid: current.valid,
      branchUrl: current.branchUrl,
    });
  }
  return result;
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
  const run = await db.agentRun.create({ data: { specChangeId, kind, instruction: instruction ?? null } });
  const controller = new AbortController();
  runRegistry.start(specChangeId, run.id, () => controller.abort());
  await db.specChange.update({ where: { id: specChangeId }, data: { status: "GENERATING", error: null } });
  // Fire and forget – the single long-lived Node process executes the run in the background.
  void executeRun({ specChangeId, runId: run.id, kind, instruction, signal: controller.signal });
  return run.id;
}

export async function startGeneration(projectId: string, issueKey: string, repository?: Partial<RepoKey> | null) {
  const key = issueKey.toUpperCase();
  await getLlmConfig(); // fail fast when the LLM is not configured
  const project = await getProject(projectId);
  const existing = await findChange(projectId, key);
  // Retrying a failed run keeps its target repository unless another one is chosen explicitly.
  const target = pickRepository(project, repository?.fullName ? repository : existing ? { provider: changeProvider(existing), fullName: existing.repository } : null);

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
      data: { repoProvider: target.provider, repository: target.fullName, baseBranch: target.baseBranch, ...(repoChanged ? { baseCommitSha: null } : {}) },
    });
    return startRun(existing.id, "GENERATE");
  }

  const jira = await JiraClient.fromSettings();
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

async function snapshotFor(change: { repoProvider: string; repository: string; baseCommitSha: string | null }) {
  if (!change.baseCommitSha) return null;
  try {
    return await ensureRepoSnapshot(await scmFor(changeProvider(change)), change.repository, change.baseCommitSha);
  } catch {
    return null;
  }
}

export async function validateChange(projectId: string, issueKey: string): Promise<ValidationResult> {
  const change = await requireDraft(projectId, issueKey);
  const artifacts = await listArtifacts(change.id);
  const repoDir = await snapshotFor(change);
  const sandbox = await materializeSandbox({ specChangeId: change.id, changeId: change.changeId, artifacts, repoDir });
  const v = await validateInSandbox(sandbox, change.changeId);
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
}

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

  const scm = await scmFor(changeProvider(change));
  const artifacts = await listArtifacts(change.id);
  const files = artifacts.map((a) => ({ path: `openspec/changes/${change.changeId}/${a.filePath}`, content: a.content }));
  if (!artifacts.some((a) => a.filePath === ".openspec.yaml")) {
    files.push({ path: `openspec/changes/${change.changeId}/.openspec.yaml`, content: defaultChangeMeta() });
  }
  const branch = deriveBranchName(change.issueKey, change.changeId);
  const result = await publishBranch(scm, change.repository, {
    baseBranch: change.baseBranch || "main",
    branch,
    message: `docs(spec): add OpenSpec for ${change.issueKey}\n\nOpenSpec change: openspec/changes/${change.changeId}\nGenerated with SpecHub.`,
    files,
    ensureOpenspecConfig: DEFAULT_OPENSPEC_CONFIG,
  });
  await db.specChange.update({
    where: { id: change.id },
    data: {
      status: "PUBLISHED",
      branch: result.branch,
      branchUrl: result.branchUrl,
      publishedCommitSha: result.commitSha,
      publishedAt: new Date(),
      lastRunId: null,
      error: null,
    },
  });
  return result;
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
  const scm = await scmFor(target.provider);
  if (!/^openspec\/changes\/(archive\/)?[^/]+$/.test(source.path)) throw new AppError("Invalid spec path.");
  const { files, headSha } = await readRemoteDirectory(scm, target.fullName, source.ref, source.path);
  if (!files.length) throw new AppError(`No files found in ${source.path}@${source.ref}.`, 404);

  const jira = await JiraClient.fromSettings();
  const ticket = await jira.getIssue(key);
  const folder = source.path.split("/").pop()!;
  const changeId = folder.replace(/^\d{4}-\d{2}-\d{2}-/, "");
  const isFeatureBranch = source.ref !== target.baseBranch;
  const { webUrl } = await scm.getRepo(target.fullName);

  const change = await db.specChange.create({
    data: {
      projectId,
      jiraIssueId: ticket.id,
      issueKey: key,
      changeId,
      status: isFeatureBranch ? "PUBLISHED" : "DRAFT",
      repoProvider: target.provider,
      repository: target.fullName,
      baseBranch: target.baseBranch,
      baseCommitSha: isFeatureBranch ? null : headSha,
      branch: isFeatureBranch ? source.ref : null,
      branchUrl: isFeatureBranch ? scm.treeUrl(webUrl, source.ref) : null,
      publishedCommitSha: isFeatureBranch ? headSha : null,
      publishedAt: isFeatureBranch ? new Date() : null,
    },
  });
  for (const f of files) {
    if (f.path.endsWith(".md") || f.path === ".openspec.yaml") await writeArtifact(change.id, null, f.path, f.content);
  }
  if (!isFeatureBranch) await validateChange(projectId, key).catch(() => null);
  return change.id;
}
