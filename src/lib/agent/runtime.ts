import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { Agent, type AgentMessage } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@mariozechner/pi-ai";
import { db } from "@/lib/db";
import { errorMessage } from "@/lib/errors";
import { JiraClient, ticketToPromptText } from "@/lib/jira/client";
import { ensureRepoSnapshot, isScmKind, requireBranchHead, scmFor, SCM_LABEL } from "@/lib/scm";
import { RepoWorkspace } from "@/lib/repo/workspace";
import { getArtifactInstructions, materializeSandbox, validateInSandbox, type ValidationResult } from "@/lib/openspec/cli";
import { getLlmConfig } from "@/lib/settings";
import { getProject } from "@/lib/projects";
import { listArtifacts, runChanges } from "@/lib/specs/artifacts";
import { runRegistry, type RunEvent } from "./events";
import { apiKeyFor, applyProviderEnvironment, resolveModel } from "./model";
import { createTools, formatValidation, type ToolRepo } from "./tools";
import { buildFixValidationPrompt, buildGeneratePrompt, buildRefinePrompt, buildSystemPrompt, type PromptRepoContext } from "./prompts";

const MAX_TURNS = Number(process.env.SPECHUB_AGENT_MAX_TURNS ?? 80);
const MAX_FIX_ATTEMPTS = 2;
const MAX_CONTEXT_TOOL_CHARS = 350_000;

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

/** Executes one agent run in the background. Never throws – all outcomes are persisted. */
export async function executeRun(p: RunParams): Promise<void> {
  const emit = (e: RunEvent) => runRegistry.emit(p.specChangeId, e);
  const status = (message: string) => emit({ type: "status", message, at: new Date().toISOString() });
  emit({ type: "run_start", runId: p.runId, kind: p.kind, at: new Date().toISOString() });

  let turnLimitHit = false;
  try {
    const change = await db.specChange.findUniqueOrThrow({ where: { id: p.specChangeId } });

    status(`Loading Jira ticket ${change.issueKey}`);
    const jira = await JiraClient.fromSettings();
    const ticket = await jira.getIssue(change.issueKey);

    const provider = isScmKind(change.repoProvider) ? change.repoProvider : "github";
    status(`Preparing ${SCM_LABEL[provider]} snapshot of ${change.repository}@${change.baseBranch}`);
    const scm = await scmFor(provider);
    let sha = change.baseCommitSha;
    if (p.kind === "GENERATE" || !sha) {
      sha = await requireBranchHead(scm, change.repository, change.baseBranch);
      await db.specChange.update({ where: { id: change.id }, data: { baseCommitSha: sha } });
    }
    const repoDir = await ensureRepoSnapshot(scm, change.repository, sha);
    const repos: ToolRepo[] = [{ name: change.repository, workspace: new RepoWorkspace(repoDir), target: true }];
    const repoContexts: PromptRepoContext[] = [];

    // Further repositories of the project are read-only context (e.g. frontend + backend).
    const project = await getProject(change.projectId);
    for (const r of project.repositories.filter((x) => !(x.provider === provider && x.fullName.toLowerCase() === change.repository.toLowerCase()))) {
      try {
        status(`Preparing context repository ${r.fullName}@${r.baseBranch} (${SCM_LABEL[r.provider]})`);
        const ctxScm = await scmFor(r.provider);
        const head = await requireBranchHead(ctxScm, r.fullName, r.baseBranch);
        const ws = new RepoWorkspace(await ensureRepoSnapshot(ctxScm, r.fullName, head));
        repos.push({ name: r.fullName, workspace: ws, target: false });
        repoContexts.push(await collectRepoContext(ws, r.fullName, r.baseBranch, head, false));
      } catch (err) {
        status(`Skipping context repository ${r.fullName}: ${errorMessage(err)}`);
      }
    }

    status("Loading OpenSpec instructions");
    const initialArtifacts = await listArtifacts(change.id);
    const sandbox = await materializeSandbox({ specChangeId: change.id, changeId: change.changeId, artifacts: initialArtifacts, repoDir });
    const instructions = await getArtifactInstructions(sandbox, change.changeId);
    const configText = await fs.readFile(path.join(sandbox, "openspec", "config.yaml"), "utf8").catch(() => "");
    const schemaName = configText.match(/^schema:\s*(\S+)/m)?.[1] ?? "spec-driven";
    repoContexts.unshift(await collectRepoContext(repos[0].workspace, change.repository, change.baseBranch, sha, true));

    const validate = async (): Promise<ValidationResult> => {
      const artifacts = await listArtifacts(change.id);
      const sb = await materializeSandbox({ specChangeId: change.id, changeId: change.changeId, artifacts, repoDir });
      const v = await validateInSandbox(sb, change.changeId);
      emit({
        type: "validation",
        valid: v.valid,
        errors: v.issues.filter((i) => i.level === "ERROR").length,
        warnings: v.issues.filter((i) => i.level === "WARNING").length,
      });
      return v;
    };

    const llm = await getLlmConfig();
    const model = resolveModel(llm);
    applyProviderEnvironment(llm);
    await db.agentRun.update({ where: { id: p.runId }, data: { model: `${model.provider}/${model.id}` } });

    const tools = createTools({
      specChangeId: change.id,
      changeId: change.changeId,
      runId: p.runId,
      ticket,
      jira,
      repos,
      validate,
      onFile: (filePath, action) => emit({ type: "file", path: filePath, action }),
    });

    const agent = new Agent({
      initialState: {
        systemPrompt: buildSystemPrompt({ changeId: change.changeId, instructions, schemaName, multiRepo: repos.length > 1 }),
        model,
        thinkingLevel: (model.reasoning ? llm.thinkingLevel : "off") as never,
        tools,
      },
      getApiKey: () => apiKeyFor(llm),
      transformContext: async (messages) => pruneToolResults(messages),
      toolExecution: "parallel",
      sessionId: p.runId,
    });

    let turns = 0;
    agent.subscribe((event) => {
      switch (event.type) {
        case "message_update": {
          const ev = event.assistantMessageEvent;
          if (ev.type === "text_delta") emit({ type: "text", delta: ev.delta });
          else if (ev.type === "thinking_delta") emit({ type: "thinking" });
          break;
        }
        case "message_end":
          if (event.message.role === "assistant" && (event.message as AssistantMessage).content.some((c) => c.type === "text")) {
            emit({ type: "text", delta: "\n\n" });
          }
          break;
        case "tool_execution_start":
          emit({ type: "tool_start", id: event.toolCallId, name: event.toolName, args: summarizeArgs(event.toolName, event.args), at: new Date().toISOString() });
          break;
        case "tool_execution_end":
          emit({ type: "tool_end", id: event.toolCallId, name: event.toolName, isError: event.isError, summary: summarizeResult(event.result) });
          break;
        case "turn_end":
          turns++;
          if (turns >= MAX_TURNS) {
            turnLimitHit = true;
            agent.abort();
          }
          break;
      }
    });
    const onAbort = () => agent.abort();
    p.signal.addEventListener("abort", onAbort);

    const ticketText = ticketToPromptText(ticket);
    const prompt =
      p.kind === "GENERATE"
        ? buildGeneratePrompt({ changeId: change.changeId, ticketText, repos: repoContexts, existingDraft: initialArtifacts })
        : buildRefinePrompt({ changeId: change.changeId, instruction: p.instruction ?? "", ticketText, repos: repoContexts, artifacts: initialArtifacts });

    status(`Agent started (${model.provider}/${model.id})`);
    await agent.prompt(prompt);
    assertRunOk(agent, p.signal, turnLimitHit);

    status("Validating with OpenSpec CLI");
    let validation = await validate();
    for (let attempt = 0; !validation.valid && attempt < MAX_FIX_ATTEMPTS; attempt++) {
      status(`Validation failed – asking the agent to fix it (attempt ${attempt + 1}/${MAX_FIX_ATTEMPTS})`);
      await agent.prompt(buildFixValidationPrompt(formatValidation(validation)));
      assertRunOk(agent, p.signal, turnLimitHit);
      validation = await validate();
    }
    p.signal.removeEventListener("abort", onAbort);

    const summary = lastAssistantText(agent.state.messages);
    const changes = await runChanges(change.id, p.runId);
    const remaining = await listArtifacts(change.id);
    if (!remaining.length) throw new Error("The agent finished without writing any artifacts.");

    await db.agentRun.update({
      where: { id: p.runId },
      data: { status: "SUCCEEDED", summary, changesJson: JSON.stringify(changes), finishedAt: new Date() },
    });
    await db.specChange.update({
      where: { id: change.id },
      data: {
        status: "DRAFT",
        error: validation.valid ? null : "OpenSpec validation still reports errors – refine the specs or fix them manually.",
        validationJson: JSON.stringify(validation),
        valid: validation.valid,
        ...(changes.length ? { lastRunId: p.runId } : {}),
      },
    });
    emit({ type: "done", status: "SUCCEEDED", at: new Date().toISOString() });
  } catch (err) {
    const cancelled = p.signal.aborted && !turnLimitHit;
    const message = cancelled ? "Cancelled by user." : errorMessage(err);
    try {
      const changes = await runChanges(p.specChangeId, p.runId);
      const remaining = await listArtifacts(p.specChangeId);
      await db.agentRun.update({
        where: { id: p.runId },
        data: { status: cancelled ? "CANCELLED" : "FAILED", error: message, changesJson: JSON.stringify(changes), finishedAt: new Date() },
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
  }
}

function assertRunOk(agent: Agent, signal: AbortSignal, turnLimitHit: boolean) {
  if (turnLimitHit) throw new Error(`Agent exceeded the maximum of ${MAX_TURNS} turns.`);
  if (signal.aborted) throw new Error("Cancelled by user.");
  const last = [...agent.state.messages].reverse().find((m) => m.role === "assistant") as AssistantMessage | undefined;
  if (agent.state.errorMessage) throw new Error(`LLM error: ${agent.state.errorMessage}`);
  if (last?.stopReason === "error") throw new Error(`LLM error: ${last.errorMessage ?? "unknown error"}`);
  if (last?.stopReason === "aborted") throw new Error("Agent run was aborted.");
}

function lastAssistantText(messages: AgentMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    const t = (m as AssistantMessage).content
      .filter((c) => c.type === "text")
      .map((c) => (c as { text: string }).text)
      .join("\n")
      .trim();
    if (t) return t;
  }
  return "";
}

function summarizeArgs(name: string, args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  if (name === "write_spec") return String(args.path ?? "");
  const s = Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" ");
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
}

function summarizeResult(result: unknown): string {
  const r = result as { content?: { type: string; text?: string }[] } | undefined;
  const t = r?.content?.find((c) => c.type === "text")?.text ?? "";
  const firstLine = t.split("\n")[0] ?? "";
  const lines = t.split("\n").length;
  return (firstLine.length > 140 ? firstLine.slice(0, 137) + "…" : firstLine) + (lines > 1 ? ` (+${lines - 1} lines)` : "");
}

/** Keeps the context bounded: older tool results are truncated once the total gets large. */
function pruneToolResults(messages: AgentMessage[]): AgentMessage[] {
  let total = 0;
  for (const m of messages) if (m.role === "toolResult") total += toolResultLength(m as ToolResultMessage);
  if (total <= MAX_CONTEXT_TOOL_CHARS) return messages;
  const out = [...messages];
  // Truncate from the oldest, keep the last 12 tool results intact.
  const toolIdx = out.map((m, i) => (m.role === "toolResult" ? i : -1)).filter((i) => i >= 0);
  for (const i of toolIdx.slice(0, Math.max(0, toolIdx.length - 12))) {
    if (total <= MAX_CONTEXT_TOOL_CHARS) break;
    const m = out[i] as ToolResultMessage;
    const len = toolResultLength(m);
    if (len < 1500) continue;
    const firstText = m.content.find((c) => c.type === "text") as { text: string } | undefined;
    const kept = (firstText?.text ?? "").slice(0, 1000);
    out[i] = { ...m, content: [{ type: "text", text: `${kept}\n… [truncated to save context – call the tool again if needed]` }] };
    total -= len - kept.length;
  }
  return out;
}

function toolResultLength(m: ToolResultMessage): number {
  return m.content.reduce((n, c) => n + (c.type === "text" ? c.text.length : 1000), 0);
}

async function collectRepoContext(repo: RepoWorkspace, repository: string, baseBranch: string, sha: string, target: boolean): Promise<PromptRepoContext> {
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
  return { repository, target, baseBranch, commitSha: sha, topLevel: top.entries, conventionFiles, existingCapabilities, openspecConfig };
}
