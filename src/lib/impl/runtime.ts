import "server-only";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { AppError, errorMessage } from "@/lib/errors";
import { JiraClient, ticketToPromptText } from "@/lib/jira/client";
import { getProject } from "@/lib/projects";
import { requireBranchHead, sameRepo, scmFor, SCM_LABEL, type ScmProvider } from "@/lib/scm";
import { getApplyProgress, openspecBin, type ApplyProgress } from "@/lib/openspec/cli";
import { getClaudeAgentConfig, getImplementationConfig } from "@/lib/settings";
import { runRegistry, type RunEvent } from "@/lib/agent/events";
import { buildEnv, openClaudeSession, spechubMcpServer, TOOL_PREFIX } from "@/lib/agent/engines/claude-agent-sdk";
import { summarizeArgs, thinkingToEffort } from "@/lib/agent/engines/shared";
import type { AgentSession } from "@/lib/agent/engines/types";
import { changeRepoKey, changeRepoRef, parseJson, specRepos, type ChangeRepo } from "@/lib/specs/repos";
import { resolveCommands, runCommand, setupFingerprint, subprojectsOf, SECRET_ENV_VARS, tail, type CommandResult, type CommandSpec, type RepoCommands } from "./checks";
import {
  changedSinceOrigin,
  changeWorkspaceDir,
  commitAll,
  diffFiles,
  excludingCreatedFiles,
  findImplWorkspaces,
  localLog,
  prepareContextRepo,
  prepareImplRepo,
  pushWorkspace,
  readMeta,
  repoDirNames,
  workspaceState,
  writeMeta,
} from "./workspace";
import { allowAll, createPolicyHook } from "./policy";
import { createImplTools, formatCheckResults } from "./tools";
import {
  buildFixChecksPrompt,
  buildFollowUpPrompt,
  buildImplementationSystemAppend,
  buildImplementPrompt,
  buildReviewFixPrompt,
  buildReviewRequest,
  specReviewerPrompt,
  type ContextRepoContext,
  type ImplRepoContext,
} from "./prompts";

const MAX_FIX_ROUNDS = Number(process.env.SPECHUB_IMPL_FIX_ROUNDS ?? 3);
const MAX_REVIEW_FIX_ROUNDS = 2;
const REVIEW_MAX_TURNS = 80;

const sumCosts = (...costs: (number | null)[]) => (costs.some((c) => c != null) ? costs.reduce<number>((a, c) => a + (c ?? 0), 0) : null);
/** Built-in Claude Code tools available to the implementation agent. */
const CODING_TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "TodoWrite", "Agent"];

export interface ImplRunParams {
  specChangeId: string;
  runId: string;
  /** Follow-up change request; empty = implement / continue the open tasks. */
  instruction?: string;
  signal: AbortSignal;
}

interface ImplRepo {
  row: ChangeRepo;
  key: string;
  name: string;
  scm: ScmProvider;
  dir: string;
  branch: string;
  commands: RepoCommands;
  setupResult: CommandResult | null;
  baseline: CommandResult[] | null;
  progress: ApplyProgress | null;
  lastChecks: CommandResult[];
}

/** Implicit gate check: the OpenSpec change must still validate in the real repository. */
function openspecCheck(changeId: string): CommandSpec {
  const bin = openspecBin();
  const cmd = bin.endsWith(".js") ? `"${process.execPath}" "${bin}"` : `"${bin}"`;
  return { name: "openspec", command: `OPENSPEC_TELEMETRY=0 ${cmd} validate "${changeId}" --type change --no-interactive`, source: "detected", display: `openspec validate ${changeId}` };
}

/** Executes one implementation run in the background. Never throws – all outcomes are persisted. */
export async function executeImplementation(p: ImplRunParams): Promise<void> {
  const emit = (e: RunEvent) => runRegistry.emit(p.specChangeId, e);
  const now = () => new Date().toISOString();
  const status = (message: string) => emit({ type: "status", message, at: now() });
  emit({ type: "run_start", runId: p.runId, kind: "IMPLEMENT", at: now() });

  let session: AgentSession | undefined;
  const repos: ImplRepo[] = [];
  let checkSeq = 0;
  let changeIdOf = "";

  /** Runs a setup command when its fingerprint changed since the last successful run (root: key ""). */
  const ensureSetup = async (r: ImplRepo, setup: CommandSpec, key: string, signal?: AbortSignal): Promise<CommandResult | null> => {
    const meta = await readMeta(r.dir);
    const fp = await setupFingerprint(r.dir, setup);
    if ((key ? meta?.setupHashes?.[key] : meta?.setupHash) === fp) return null;
    const id = `chk-${++checkSeq}`;
    emit({ type: "check", id, repository: r.name, name: setup.name, command: setup.display ?? setup.command, stage: "setup", phase: "start", at: now() });
    const res = await excludingCreatedFiles(r.dir, () => runCommand(r.dir, setup, { signal: signal ?? p.signal, setup: true }));
    emit({ type: "check", id, repository: r.name, name: setup.name, command: setup.display ?? setup.command, stage: "setup", phase: "end", ok: res.ok, exitCode: res.exitCode, durationMs: res.durationMs, at: now() });
    if (res.ok) {
      const fresh = await readMeta(r.dir);
      if (fresh) await writeMeta(r.dir, key ? { ...fresh, setupHashes: { ...fresh.setupHashes, [key]: fp } } : { ...fresh, setupHash: fp });
    }
    return res;
  };

  /** Root checks + checks of the sub-projects the change touches + OpenSpec validation. */
  const gateSpecs = async (r: ImplRepo, signal?: AbortSignal): Promise<{ specs: CommandSpec[]; failedSetups: CommandResult[] }> => {
    const touched = r.commands.subprojects.length ? subprojectsOf(r.commands.subprojects, await changedSinceOrigin(r.dir)) : [];
    const specs: CommandSpec[] = [...r.commands.checks];
    const failedSetups: CommandResult[] = [];
    for (const s of touched) {
      if (p.signal.aborted || signal?.aborted) break;
      const res = s.setup ? await ensureSetup(r, s.setup, s.path, signal) : null;
      if (res && !res.ok) failedSetups.push(res);
      specs.push(...s.checks);
    }
    specs.push(openspecCheck(changeIdOf));
    return { specs, failedSetups };
  };

  const runChecks = async (r: ImplRepo, stage: "baseline" | "gate" | "agent", only?: string[], signal?: AbortSignal): Promise<CommandResult[]> => {
    const { specs: all, failedSetups } = await gateSpecs(r, signal);
    const specs = all.filter((c) => !only?.length || only.includes(c.name));
    const results: CommandResult[] = [...failedSetups]; // a failed sub-project install is a failed check, too
    await excludingCreatedFiles(r.dir, async () => {
      for (const c of specs) {
        if (p.signal.aborted || signal?.aborted) break;
        const id = `chk-${++checkSeq}`;
        emit({ type: "check", id, repository: r.name, name: c.name, command: c.display ?? c.command, stage, phase: "start", at: now() });
        const res = await runCommand(r.dir, c, { signal: signal ?? p.signal });
        emit({ type: "check", id, repository: r.name, name: c.name, command: c.display ?? c.command, stage, phase: "end", ok: res.ok, exitCode: res.exitCode, durationMs: res.durationMs, at: now() });
        results.push(res);
      }
    });
    if (stage !== "baseline" && !only?.length) {
      r.lastChecks = results;
      await db.changeRepo.update({ where: { id: r.row.id }, data: { checksJson: JSON.stringify(storeChecks(results)) } });
    }
    return results;
  };

  try {
    const change = await db.specChange.findUniqueOrThrow({ where: { id: p.specChangeId } });
    changeIdOf = change.changeId;
    const primaryRef = changeRepoRef({ provider: change.repoProvider, fullName: change.repository });

    status(`Loading Jira ticket ${change.issueKey}`);
    const jira = await JiraClient.fromSettings();
    const ticket = await jira.getIssue(change.issueKey);
    const project = await getProject(change.projectId);
    const cfg = await getClaudeAgentConfig();
    const implCfg = await getImplementationConfig();

    const rows = await specRepos(change.id, primaryRef);
    for (const r of rows.filter((x) => !x.branch)) status(`Skipping ${r.fullName}: its specs have no feature branch yet (create the branch first).`);
    const implRows = rows.filter((x) => x.branch);
    if (!implRows.length) throw new AppError("No feature branch exists yet – create the branch(es) first.", 409);

    const contextRepos = project.repositories.filter((r) => !implRows.some((x) => sameRepo(changeRepoRef(x), r)));
    const dirNames = repoDirNames([...implRows.map((r) => r.fullName), ...contextRepos.map((r) => r.fullName)]);
    const root = changeWorkspaceDir(change.id);
    await fs.mkdir(root, { recursive: true });
    const existingDirs = await findImplWorkspaces(change.id);

    // 1) Workspaces
    for (const row of implRows) {
      const ref = changeRepoRef(row);
      const scm = await scmFor(ref.provider);
      const dir = existingDirs.get(row.fullName.toLowerCase()) ?? path.join(root, dirNames.get(row.fullName)!);
      status(`Preparing workspace ${row.fullName} @ ${row.branch} (${SCM_LABEL[ref.provider]})`);
      const { meta, action } = await prepareImplRepo({ scm, fullName: row.fullName, branch: row.branch!, dir });
      if (action !== "unchanged") status(action === "created" ? `Workspace created from ${row.branch} @ ${meta.remoteHeadSha.slice(0, 8)}` : `Workspace synced with new remote commits (${meta.remoteHeadSha.slice(0, 8)})`);
      await db.changeRepo.update({ where: { id: row.id }, data: { remoteHeadSha: meta.remoteHeadSha } });
      const projectRepo = project.repositories.find((r) => sameRepo(r, ref));
      const projectRow = projectRepo
        ? await db.projectRepository.findFirst({ where: { projectId: project.id, provider: ref.provider, fullName: projectRepo.fullName } })
        : null;
      const commands = await resolveCommands(dir, { setupCommand: projectRow?.setupCommand, checkCommands: projectRow?.checkCommands });
      repos.push({
        row,
        key: changeRepoKey(row),
        name: row.fullName,
        scm,
        dir,
        branch: row.branch!,
        commands,
        setupResult: null,
        baseline: parseJson<CommandResult[] | null>(row.baselineJson, null),
        progress: null,
        lastChecks: [],
      });
    }
    const context: ContextRepoContext[] = [];
    for (const r of contextRepos) {
      try {
        const scm = await scmFor(r.provider);
        const sha = await requireBranchHead(scm, r.fullName, r.baseBranch);
        const dir = path.join(root, dirNames.get(r.fullName)!);
        status(`Preparing read-only context ${r.fullName}@${r.baseBranch}`);
        await prepareContextRepo({ scm, fullName: r.fullName, sha, dir });
        context.push({ name: r.fullName, dir });
      } catch (err) {
        status(`Skipping context repository ${r.fullName}: ${errorMessage(err)}`);
      }
    }

    // 2) Setup (dependencies) – only when the command or the lock files changed since the last successful setup
    for (const r of repos) {
      if (!r.commands.setup) continue;
      const res = await ensureSetup(r, r.commands.setup, "");
      r.setupResult = res;
      if (res && !res.ok) status(`Setup failed in ${r.name} (exit ${res.exitCode}) – the agent will see the output and can fix the environment.`);
    }
    for (const r of repos) {
      if (r.commands.subprojects.length) {
        status(`${r.name}: ${r.commands.subprojects.length} sub-projects detected – the gate runs the checks of those the change touches`);
      }
    }
    if (p.signal.aborted) throw new Error("Cancelled by user.");

    // 3) Baseline: checks on the untouched feature branch, so pre-existing failures are not blamed on the agent
    for (const r of repos) {
      if (r.baseline) continue;
      const st = await workspaceState(r.dir);
      const log = await localLog(r.dir, 2);
      if (st.dirty || log.length > 0) continue; // the workspace already contains work – no clean baseline possible
      status(`Baseline: running checks on the untouched branch of ${r.name}`);
      r.baseline = await runChecks(r, "baseline");
      await db.changeRepo.update({ where: { id: r.row.id }, data: { baselineJson: JSON.stringify(storeChecks(r.baseline)) } });
    }
    if (p.signal.aborted) throw new Error("Cancelled by user.");

    for (const r of repos) r.progress = await getApplyProgress(r.dir, change.changeId);

    const repoCtx = (): ImplRepoContext[] =>
      repos.map((r) => ({
        name: r.name,
        dir: r.dir,
        branch: r.branch,
        baseBranch: r.row.baseBranch,
        setup: r.commands.setup,
        checks: [...r.commands.checks, { name: "openspec", command: `openspec validate ${change.changeId}`, source: "detected" as const }],
        subprojects: r.commands.subprojects,
        setupResult: r.setupResult,
        baselineFailures: (r.baseline ?? []).filter((c) => !c.ok).map((c) => c.name),
        progress: r.progress,
      }));

    // 4) Agent session (Claude Code harness with built-in coding tools)
    const tools = createImplTools({
      changeId: change.changeId,
      ticket,
      jira,
      repos: repos.map((r) => ({ name: r.name, dir: r.dir })),
      runChecks: (tr, only, signal) => runChecks(repos.find((r) => r.dir === tr.dir)!, "agent", only, signal),
    });
    const env = buildEnv(cfg);
    for (const k of SECRET_ENV_VARS) {
      const neededByClaude =
        (cfg.authType === "api-key" && k === "ANTHROPIC_API_KEY") ||
        (cfg.authType === "oauth-token" && k === "CLAUDE_CODE_OAUTH_TOKEN") ||
        (cfg.authType === "environment" && ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "AWS_BEARER_TOKEN_BEDROCK"].includes(k));
      if (!neededByClaude) delete env[k];
    }
    Object.assign(env, {
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1", // strip Anthropic/cloud credentials from Bash and hook subprocesses
      CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1", // CLAUDE.md of the other repositories, too
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      // Headless run: a backgrounded subagent or shell command outlives the turn and its result is lost when SpecHub moves on.
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
      DISABLE_AUTOUPDATER: "1",
      CI: "1",
    });
    delete env.NODE_ENV;

    const writableRoots = repos.map((r) => r.dir);
    const relativize = (p0: unknown) => {
      const s = String(p0 ?? "");
      return s.startsWith(root + path.sep) ? s.slice(root.length + 1) : s;
    };
    const describeTool = (name: string, input: Record<string, unknown>): string => {
      switch (name) {
        case "Bash":
          return String(input.command ?? "").split("\n")[0].slice(0, 200);
        case "Read":
        case "Write":
        case "Edit":
        case "MultiEdit":
        case "NotebookEdit":
          return relativize(input.file_path ?? input.notebook_path);
        case "Grep":
          return `${String(input.pattern ?? "")}${input.path ? ` in ${relativize(input.path)}` : ""}${input.glob ? ` (${String(input.glob)})` : ""}`.slice(0, 200);
        case "Glob":
          return `${String(input.pattern ?? "")}${input.path ? ` in ${relativize(input.path)}` : ""}`;
        case "Agent":
          return `${String(input.subagent_type ?? "agent")}: ${String(input.description ?? "")}`;
        case "TodoWrite":
          return `${Array.isArray(input.todos) ? input.todos.length : 0} todos`;
        default:
          return summarizeArgs(name, input);
      }
    };
    const onToolUse = (name: string, input: Record<string, unknown>) => {
      if (!["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(name)) return;
      const file = String(input.file_path ?? input.notebook_path ?? "");
      if (!file) return;
      emit({ type: "file", path: relativize(file), action: name === "Write" && !fsSync.existsSync(file) ? "added" : "modified" });
    };

    const sandboxOptions = implCfg.sandbox
      ? {
          sandbox: {
            enabled: true,
            failIfUnavailable: true,
            autoAllowBashIfSandboxed: true,
            allowUnsandboxedCommands: false,
            network: { allowedDomains: implCfg.allowedDomains, allowLocalBinding: true },
          },
        }
      : {};
    const model = implCfg.model;
    status(`Starting Claude Code (${model}, effort ${thinkingToEffort(implCfg.thinkingLevel)}) in ${repos.map((r) => path.basename(r.dir)).join(", ")}`);
    const agent = openClaudeSession({
      cfg,
      maxTurns: implCfg.maxTurns,
      emit,
      describeTool,
      onToolUse,
      options: {
        model,
        env,
        cwd: repos[0].dir,
        additionalDirectories: [...repos.slice(1).map((r) => r.dir), ...context.map((c) => c.dir)],
        tools: CODING_TOOLS,
        allowedTools: tools.map((t) => TOOL_PREFIX + t.name),
        mcpServers: { spechub: spechubMcpServer(tools) },
        strictMcpConfig: true, // no .mcp.json servers from the repository
        settingSources: ["project"], // the repository's CLAUDE.md / AGENTS.md, .claude/settings.json, skills
        settings: { disableClaudeAiConnectors: true },
        skills: "all",
        persistSession: false,
        permissionMode: "default",
        canUseTool: allowAll,
        hooks: { PreToolUse: [{ hooks: [createPolicyHook({ writableRoots })] }] },
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: buildImplementationSystemAppend({ issueKey: change.issueKey, changeId: change.changeId, repos: repoCtx(), context, sandbox: implCfg.sandbox }),
        },
        ...sandboxOptions,
        maxTurns: implCfg.maxTurns,
        ...(implCfg.maxBudgetUsd ? { maxBudgetUsd: implCfg.maxBudgetUsd } : {}),
        effort: thinkingToEffort(implCfg.thinkingLevel),
        includePartialMessages: true,
      },
    });
    session = agent;
    await db.agentRun.update({ where: { id: p.runId }, data: { model: `anthropic/${model}` } });
    const onAbort = () => agent.abort();
    p.signal.addEventListener("abort", onAbort);
    const promptAgent = async (text: string) => {
      await agent.prompt(text);
      if (p.signal.aborted) throw new Error("Cancelled by user.");
    };

    const ticketText = ticketToPromptText(ticket);
    const followUp = !!p.instruction?.trim();
    if (followUp) {
      const log = (await Promise.all(repos.map(async (r) => (await localLog(r.dir)).map((c) => `${r.name}: ${c.sha.slice(0, 8)} ${c.subject}`)))).flat().join("\n");
      await promptAgent(buildFollowUpPrompt({ changeId: change.changeId, instruction: p.instruction!.trim(), ticketText, repos: repoCtx(), log }));
    } else {
      const resume = repos.some((r) => (r.progress?.complete ?? 0) > 0);
      await promptAgent(buildImplementPrompt({ changeId: change.changeId, ticketText, resume, repos: repoCtx() }));
    }
    // The answer to the implement/follow-up prompt is the run summary; fix rounds only answer with short notes.
    let summary = agent.lastText();

    // 5) Verification gate (run by SpecHub, not trusted from the agent) with fix rounds
    const gate = async () => {
      status("Verification gate: running checks");
      const failures: { repo: string; result: CommandResult; preExisting: boolean }[] = [];
      for (const r of repos) {
        for (const res of await runChecks(r, "gate")) {
          if (res.ok) continue;
          const preExisting = !!r.baseline?.some((b) => b.name === res.name && !b.ok);
          failures.push({ repo: r.name, result: res, preExisting });
        }
      }
      return failures;
    };
    const fixLoop = async (rounds: number) => {
      let failures = await gate();
      for (let i = 1; i <= rounds && failures.some((f) => !f.preExisting); i++) {
        status(`Checks failed – asking the agent to fix them (round ${i}/${rounds})`);
        await promptAgent(buildFixChecksPrompt(failures, i, rounds));
        failures = await gate();
      }
      return failures;
    };
    let failures = await fixLoop(MAX_FIX_ROUNDS);

    let reviewCost: number | null = null;
    if (implCfg.review && !followUp && !failures.some((f) => !f.preExisting)) {
      // A separate read-only session that SpecHub waits for – not a subagent of the implementer, whose result could be
      // lost or summarized away. It starts with a fresh context and knows only the change and the code.
      status("Independent spec review (separate read-only Claude session)");
      const reviewer = openClaudeSession({
        cfg,
        maxTurns: REVIEW_MAX_TURNS,
        emit,
        describeTool,
        options: {
          model,
          env,
          cwd: repos[0].dir,
          additionalDirectories: [...repos.slice(1).map((r) => r.dir), ...context.map((c) => c.dir)],
          tools: ["Read", "Grep", "Glob", "Bash"],
          strictMcpConfig: true,
          settingSources: ["project"],
          settings: { disableClaudeAiConnectors: true },
          persistSession: false,
          permissionMode: "default",
          canUseTool: allowAll,
          hooks: { PreToolUse: [{ hooks: [createPolicyHook({ writableRoots: [] })] }] },
          systemPrompt: { type: "preset", preset: "claude_code", append: specReviewerPrompt(change.changeId) },
          ...sandboxOptions,
          maxTurns: REVIEW_MAX_TURNS,
          effort: thinkingToEffort(implCfg.thinkingLevel),
          includePartialMessages: true,
        },
      });
      const abortReview = () => reviewer.abort();
      p.signal.addEventListener("abort", abortReview);
      let review = "";
      try {
        await reviewer.prompt(buildReviewRequest(change.changeId, repoCtx()));
        review = reviewer.lastText().trim();
      } catch (err) {
        if (p.signal.aborted) throw new Error("Cancelled by user.");
        status(`Spec review failed: ${errorMessage(err)} – continuing without review`);
      } finally {
        p.signal.removeEventListener("abort", abortReview);
        reviewCost = reviewer.costUsd?.() ?? null;
        await reviewer.close().catch(() => null);
      }
      if (review) {
        const blocking = (review.match(/\[BLOCKING\]/g) ?? []).length;
        const minor = (review.match(/\[MINOR\]/g) ?? []).length;
        const ok = /Verdict:\s*OK/i.test(review) && !blocking;
        status(`Spec review: ${ok ? "OK" : "changes required"} (${blocking} blocking, ${minor} minor)`);
        if (!ok || minor) {
          await promptAgent(buildReviewFixPrompt(review, ok));
          summary = agent.lastText();
          failures = await fixLoop(MAX_REVIEW_FIX_ROUNDS);
        } else {
          summary = `${summary}\n\n**Spec review:** OK, no findings.`;
        }
      }
    }
    p.signal.removeEventListener("abort", onAbort);
    const totalCost = sumCosts(agent.costUsd?.() ?? null, reviewCost);

    // 6) Finalize: commit leftovers, progress, diff, push
    const result = await finalize({ change, repos, emit: status, autoPush: implCfg.autoPush, gatePassed: !failures.some((f) => !f.preExisting) });
    const blocking = failures.filter((f) => !f.preExisting);
    const problems = [
      ...blocking.map((f) => `${f.repo}: check “${f.result.name}” fails`),
      ...result.openTasks.map((t) => `${t.repo}: ${t.open} of ${t.total} tasks still open`),
      ...result.pushErrors,
    ];
    await db.agentRun.update({
      where: { id: p.runId },
      data: { status: "SUCCEEDED", summary, changesJson: JSON.stringify(result.changes), finishedAt: new Date(), costUsd: totalCost },
    });
    await db.specChange.update({
      where: { id: change.id },
      data: { implStatus: problems.length ? "ATTENTION" : "SUCCEEDED", implError: problems.length ? problems.join("\n") : null },
    });
    emit({ type: "done", status: "SUCCEEDED", at: now() });
  } catch (err) {
    const cancelled = p.signal.aborted;
    const message = cancelled ? "Cancelled by user." : errorMessage(err);
    try {
      const changes = await Promise.all(repos.map(async (r) => (await diffFiles(r.dir).catch(() => [])).map((f) => ({ repository: r.name, path: f.path, action: f.action }))));
      for (const r of repos) await storeRepoState(r, changeIdOf).catch(() => null);
      await db.agentRun.update({
        where: { id: p.runId },
        data: { status: cancelled ? "CANCELLED" : "FAILED", error: message, changesJson: JSON.stringify(changes.flat()), finishedAt: new Date(), costUsd: session?.costUsd?.() ?? null },
      });
      await db.specChange.update({ where: { id: p.specChangeId }, data: { implStatus: cancelled ? "CANCELLED" : "FAILED", implError: message } });
    } catch (persistErr) {
      console.error("[spechub] failed to persist implementation failure", persistErr);
    }
    emit({ type: "done", status: cancelled ? "CANCELLED" : "FAILED", error: message, at: now() });
  } finally {
    await session?.close().catch((err) => console.error("[spechub] failed to close implementation session", err));
  }
}

/** Check results as stored in the database (output shortened). */
function storeChecks(results: CommandResult[]): CommandResult[] {
  return results.map((r) => ({ ...r, outputTail: tail(r.outputTail, r.ok ? 1500 : 8000) }));
}

/** Task progress + diff of a workspace → ChangeRepo. */
async function storeRepoState(r: { row: ChangeRepo; dir: string }, changeId: string) {
  const progress = await getApplyProgress(r.dir, changeId);
  const diff = await diffFiles(r.dir);
  await db.changeRepo.update({
    where: { id: r.row.id },
    data: { tasksJson: progress ? JSON.stringify(progress) : null, diffJson: JSON.stringify(diff) },
  });
  return { progress, diff };
}

async function finalize(opts: {
  change: { id: string; issueKey: string; changeId: string };
  repos: ImplRepo[];
  emit: (m: string) => void;
  autoPush: boolean;
  gatePassed: boolean;
}) {
  const changes: { repository: string; path: string; action: string }[] = [];
  const openTasks: { repo: string; open: number; total: number }[] = [];
  const pushErrors: string[] = [];
  for (const r of opts.repos) {
    if (await commitAll(r.dir, `chore: remaining changes of the implementation run (${opts.change.issueKey})\n\nCommitted by SpecHub – the agent left these changes uncommitted.`)) {
      opts.emit(`${r.name}: committed changes the agent left uncommitted`);
    }
    const { progress, diff } = await storeRepoState(r, opts.change.changeId);
    for (const f of diff) changes.push({ repository: r.name, path: f.path, action: f.action });
    if (progress && progress.complete < progress.total) openTasks.push({ repo: r.name, open: progress.total - progress.complete, total: progress.total });
  }
  if (opts.autoPush && opts.gatePassed) {
    for (const r of opts.repos) {
      try {
        const res = await pushRepo(r);
        if (res.pushed) opts.emit(`Pushed ${res.pushed} commit${res.pushed === 1 ? "" : "s"} to ${r.name}@${r.branch}`);
        for (const s of res.skipped) opts.emit(`${r.name}: not pushed – ${s}`);
      } catch (err) {
        pushErrors.push(`${r.name}: push failed – ${errorMessage(err)}`);
        opts.emit(`Push to ${r.name} failed: ${errorMessage(err)}`);
      }
    }
  } else if (opts.autoPush) {
    opts.emit("Not pushed: the verification gate still fails. Review the result and use “Push” to push anyway.");
  }
  return { changes, openTasks, pushErrors };
}

/** Pushes the unpushed local commits of one workspace. */
export async function pushRepo(r: { row: ChangeRepo; scm: ScmProvider; dir: string }) {
  const res = await pushWorkspace({ scm: r.scm, fullName: r.row.fullName, dir: r.dir });
  await db.changeRepo.update({
    where: { id: r.row.id },
    data: { remoteHeadSha: res.remoteHeadSha, ...(res.pushed.length ? { pushedAt: new Date() } : {}) },
  });
  return { pushed: res.pushed.length, skipped: res.skipped, remoteHeadSha: res.remoteHeadSha };
}

export { formatCheckResults };
