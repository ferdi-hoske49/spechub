import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { db } from "@/lib/db";
import { errorMessage } from "@/lib/errors";
import { JiraClient, ticketToPromptText } from "@/lib/jira/client";
import { ensureRepoSnapshot, isScmKind, parseRepoKey, repoKeyOf, requireBranchHead, sameRepo, scmFor, SCM_LABEL } from "@/lib/scm";
import { RepoWorkspace } from "@/lib/repo/workspace";
import { getArtifactInstructions, materializeSandbox, validateInSandbox, type ValidationResult } from "@/lib/openspec/cli";
import { getProject } from "@/lib/projects";
import { artifactRepoKeys, listArtifacts, runChanges } from "@/lib/specs/artifacts";
import { changeRepoKey, ensureChangeRepo, listChangeRepos, pruneChangeRepos } from "@/lib/specs/repos";
import { runRegistry, type RunEvent } from "./events";
import { getAgentEngine, type AgentSession } from "./engines";
import { createTools, formatChangeValidation, type ChangeValidation, type RepoValidation, type ToolRepo } from "./tools";
import { buildFixValidationPrompt, buildGeneratePrompt, buildRefinePrompt, buildSystemPrompt, type PromptRepoContext } from "./prompts";

const MAX_TURNS = Number(process.env.SPECHUB_AGENT_MAX_TURNS ?? 80);
const MAX_FIX_ATTEMPTS = 2;

export interface RunParams {
  specChangeId: string;
  runId: string;
  kind: "GENERATE" | "REFINE";
  instruction?: string;
  signal: AbortSignal;
}

const CONVENTION_FILES = [
  "README.md",
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  ".github/copilot-instructions.md",
  "openspec/project.md",
  "openspec/AGENTS.md",
  "docs",
  "package.json",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
];

/** Combines per-repository validation results into one (issues are prefixed with the repository in multi-repository changes). */
export function combineValidation(repos: RepoValidation[]): ValidationResult {
  const multi = repos.length > 1;
  return {
    valid: repos.length > 0 && repos.every((r) => r.result.valid),
    ranAt: new Date().toISOString(),
    issues: repos.flatMap((r) => r.result.issues.map((i) => (multi ? { ...i, path: i.path ? `${r.name}: ${i.path}` : r.name } : i))),
  };
}

/** Validates the change in every repository that has artifacts and stores the per-repository results. */
export async function validateChangeRepos(
  change: { id: string; changeId: string },
  repos: { key: string; name: string; repoDir: string | null }[],
): Promise<ChangeValidation> {
  const keys = new Set(await artifactRepoKeys(change.id));
  const results: RepoValidation[] = [];
  for (const r of repos) {
    if (!keys.has(r.key)) continue;
    const artifacts = await listArtifacts(change.id, r.key);
    const sb = await materializeSandbox({ specChangeId: change.id, repoKey: r.key, changeId: change.changeId, artifacts, repoDir: r.repoDir });
    const result = await validateInSandbox(sb, change.changeId);
    results.push({ key: r.key, name: r.name, result });
    const ref = parseRepoKey(r.key);
    if (ref) {
      await db.changeRepo.updateMany({
        where: { specChangeId: change.id, provider: ref.provider, fullName: ref.fullName },
        data: { validationJson: JSON.stringify(result), valid: result.valid },
      });
    }
  }
  return { valid: results.length > 0 && results.every((r) => r.result.valid), repos: results };
}

/** Executes one agent run in the background. Never throws – all outcomes are persisted. */
export async function executeRun(p: RunParams): Promise<void> {
  const emit = (e: RunEvent) => runRegistry.emit(p.specChangeId, e);
  const status = (message: string) => emit({ type: "status", message, at: new Date().toISOString() });
  emit({ type: "run_start", runId: p.runId, kind: p.kind, at: new Date().toISOString() });

  let session: AgentSession | undefined;
  try {
    const change = await db.specChange.findUniqueOrThrow({ where: { id: p.specChangeId } });

    status(`Loading Jira ticket ${change.issueKey}`);
    const jira = await JiraClient.fromSettings();
    const ticket = await jira.getIssue(change.issueKey);

    const provider = isScmKind(change.repoProvider) ? change.repoProvider : "github";
    const primaryRef = { provider, fullName: change.repository };
    const project = await getProject(change.projectId);
    // Repositories of the project (the primary one first – also when it was removed from the project meanwhile).
    const projectRepos = [
      project.repositories.find((r) => sameRepo(r, primaryRef)) ?? { provider, fullName: change.repository, baseBranch: change.baseBranch },
      ...project.repositories.filter((r) => !sameRepo(r, primaryRef)),
    ];
    const existingRows = await listChangeRepos(change.id);
    const specKeys = new Set(await artifactRepoKeys(change.id));
    const auto = change.repoScope === "auto";

    const repos: ToolRepo[] = [];
    const repoContexts: PromptRepoContext[] = [];
    for (const [i, r] of projectRepos.entries()) {
      const isPrimary = i === 0;
      const key = repoKeyOf(r);
      const row = existingRows.find((x) => changeRepoKey(x) === key);
      try {
        status(`Preparing ${SCM_LABEL[r.provider]} snapshot of ${r.fullName}@${r.baseBranch}${isPrimary ? "" : " (context)"}`);
        const scm = await scmFor(r.provider);
        // Refinements keep the commit the specs were written against; new generations start from the current head.
        const sha = p.kind === "REFINE" && row?.baseCommitSha ? row.baseCommitSha : await requireBranchHead(scm, r.fullName, r.baseBranch);
        const ws = new RepoWorkspace(await ensureRepoSnapshot(scm, r.fullName, sha));
        const writable = auto || isPrimary || specKeys.has(key);
        repos.push({ name: r.fullName, key, provider: r.provider, baseBranch: r.baseBranch, sha, workspace: ws, writable, primary: isPrimary });
        if (isPrimary || specKeys.has(key) || (p.kind === "GENERATE" && row)) {
          await ensureChangeRepo(change.id, { provider: r.provider, fullName: r.fullName, baseBranch: r.baseBranch, baseCommitSha: sha });
        }
        repoContexts.push(await collectRepoContext(ws, r.fullName, r.baseBranch, sha, isPrimary ? "primary" : writable ? "writable" : "context"));
      } catch (err) {
        if (isPrimary) throw err;
        status(`Skipping repository ${r.fullName}: ${errorMessage(err)}`);
      }
    }
    const primary = repos[0];
    if (p.kind === "GENERATE") await db.specChange.update({ where: { id: change.id }, data: { baseCommitSha: primary.sha } });

    status("Loading OpenSpec instructions");
    const initialArtifacts = await listArtifacts(change.id);
    const sandbox = await materializeSandbox({
      specChangeId: change.id,
      repoKey: primary.key,
      changeId: change.changeId,
      artifacts: initialArtifacts.filter((a) => a.repoKey === primary.key),
      repoDir: primary.workspace.root,
    });
    const instructions = await getArtifactInstructions(sandbox, change.changeId);
    const configText = await fs.readFile(path.join(sandbox, "openspec", "config.yaml"), "utf8").catch(() => "");
    const schemaName = configText.match(/^schema:\s*(\S+)/m)?.[1] ?? "spec-driven";

    const validate = async (): Promise<ChangeValidation> => {
      const v = await validateChangeRepos(change, repos.map((r) => ({ key: r.key, name: r.name, repoDir: r.workspace.root })));
      const combined = combineValidation(v.repos);
      emit({
        type: "validation",
        valid: v.valid,
        errors: combined.issues.filter((i) => i.level === "ERROR").length,
        warnings: combined.issues.filter((i) => i.level === "WARNING").length,
      });
      return v;
    };

    const tools = createTools({
      specChangeId: change.id,
      changeId: change.changeId,
      runId: p.runId,
      ticket,
      jira,
      repos,
      validate,
      onFile: (repo, filePath, action) => {
        emit({ type: "file", path: repos.filter((r) => r.writable).length > 1 ? `${repo.name}: ${filePath}` : filePath, action });
        if (!repo.primary) void ensureChangeRepo(change.id, { provider: repo.provider, fullName: repo.name, baseBranch: repo.baseBranch, baseCommitSha: repo.sha });
      },
    });

    const engine = await getAgentEngine();
    status(`Starting ${engine.label}`);
    const writableNames = repos.filter((r) => r.writable).map((r) => r.name);
    const agent = await engine.createSession({
      runId: p.runId,
      systemPrompt: buildSystemPrompt({ changeId: change.changeId, instructions, schemaName, multiRepo: repos.length > 1, writableRepos: writableNames, primaryRepo: primary.name }),
      tools,
      maxTurns: MAX_TURNS,
      emit,
    });
    session = agent;
    await db.agentRun.update({ where: { id: p.runId }, data: { model: agent.model } });

    const onAbort = () => agent.abort();
    p.signal.addEventListener("abort", onAbort);
    const promptAgent = async (text: string) => {
      await agent.prompt(text);
      if (p.signal.aborted) throw new Error("Cancelled by user.");
    };

    const ticketText = ticketToPromptText(ticket);
    const keyName = (key: string) => repos.find((r) => r.key === key)?.name ?? key;
    const promptArtifacts = initialArtifacts.map((a) => ({ filePath: writableNames.length > 1 ? `[${keyName(a.repoKey)}] ${a.filePath}` : a.filePath, content: a.content }));
    const prompt =
      p.kind === "GENERATE"
        ? buildGeneratePrompt({ changeId: change.changeId, ticketText, repos: repoContexts, existingDraft: promptArtifacts, writableRepos: writableNames })
        : buildRefinePrompt({ changeId: change.changeId, instruction: p.instruction ?? "", ticketText, repos: repoContexts, artifacts: promptArtifacts });

    status(`Agent started (${engine.id}: ${agent.model})`);
    await promptAgent(prompt);

    status("Validating with OpenSpec CLI");
    let validation = await validate();
    for (let attempt = 0; !validation.valid && attempt < MAX_FIX_ATTEMPTS; attempt++) {
      status(`Validation failed – asking the agent to fix it (attempt ${attempt + 1}/${MAX_FIX_ATTEMPTS})`);
      await promptAgent(buildFixValidationPrompt(formatChangeValidation(validation)));
      validation = await validate();
    }
    p.signal.removeEventListener("abort", onAbort);

    const summary = agent.lastText();
    const changes = await namedRunChanges(change.id, p.runId, keyName);
    const remaining = await listArtifacts(change.id);
    if (!remaining.length) throw new Error("The agent finished without writing any artifacts.");
    await pruneChangeRepos(change.id);
    const combined = combineValidation(validation.repos);

    await db.agentRun.update({
      where: { id: p.runId },
      data: { status: "SUCCEEDED", summary, changesJson: JSON.stringify(changes), finishedAt: new Date(), costUsd: agent.costUsd?.() ?? null },
    });
    await db.specChange.update({
      where: { id: change.id },
      data: {
        status: "DRAFT",
        error: combined.valid ? null : "OpenSpec validation still reports errors – refine the specs or fix them manually.",
        validationJson: JSON.stringify(combined),
        valid: combined.valid,
        ...(changes.length ? { lastRunId: p.runId } : {}),
      },
    });
    emit({ type: "done", status: "SUCCEEDED", at: new Date().toISOString() });
  } catch (err) {
    const cancelled = p.signal.aborted;
    const message = cancelled ? "Cancelled by user." : errorMessage(err);
    try {
      const changes = await namedRunChanges(p.specChangeId, p.runId, (k) => parseRepoKey(k)?.fullName ?? k);
      const remaining = await listArtifacts(p.specChangeId);
      await db.agentRun.update({
        where: { id: p.runId },
        data: { status: cancelled ? "CANCELLED" : "FAILED", error: message, changesJson: JSON.stringify(changes), finishedAt: new Date(), costUsd: session?.costUsd?.() ?? null },
      });
      const change = await db.specChange.findUnique({ where: { id: p.specChangeId } });
      if (change) {
        const keepDraft = p.kind === "REFINE" && remaining.length > 0;
        await db.specChange.update({
          where: { id: p.specChangeId },
          data: {
            status: keepDraft ? "DRAFT" : "ERROR",
            error: keepDraft ? `Last refinement ${cancelled ? "was cancelled" : "failed"}: ${message}` : message,
            ...(changes.length && keepDraft ? { lastRunId: p.runId } : {}),
          },
        });
      }
    } catch (persistErr) {
      console.error("[spechub] failed to persist run failure", persistErr);
    }
    emit({ type: "done", status: cancelled ? "CANCELLED" : "FAILED", error: message, at: new Date().toISOString() });
  } finally {
    await session?.close().catch((err) => console.error("[spechub] failed to close agent session", err));
  }
}

/** Run changes with the repository name (for the run log). */
async function namedRunChanges(specChangeId: string, runId: string, nameOf: (key: string) => string) {
  const changes = await runChanges(specChangeId, runId);
  const multi = new Set(changes.map((c) => c.repoKey)).size > 1 || (await artifactRepoKeys(specChangeId)).length > 1;
  return changes.map((c) => ({ path: c.path, action: c.action, ...(multi ? { repository: nameOf(c.repoKey) } : {}) }));
}

async function collectRepoContext(repo: RepoWorkspace, repository: string, baseBranch: string, sha: string, role: PromptRepoContext["role"]): Promise<PromptRepoContext> {
  const top = await repo.list(".", 1, 200);
  const conventionFiles: string[] = [];
  for (const f of CONVENTION_FILES) if (await repo.exists(f)) conventionFiles.push(f);
  const existingCapabilities: string[] = [];
  if (await repo.exists("openspec/specs")) {
    for await (const f of repo.walkFiles("openspec/specs")) {
      if (f.endsWith("/spec.md")) existingCapabilities.push(f.replace(/^openspec\/specs\//, "").replace(/\/spec\.md$/, ""));
    }
  }
  existingCapabilities.sort();
  let openspecConfig: string | null = null;
  for (const f of ["openspec/config.yaml", "openspec/config.yml"]) {
    if (await repo.exists(f)) {
      openspecConfig = await fs.readFile(repo.resolve(f), "utf8");
      break;
    }
  }
  return { repository, role, baseBranch, commitSha: sha, topLevel: top.entries, conventionFiles, existingCapabilities, openspecConfig };
}
