import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { db } from "@/lib/db";
import { AppError, errorMessage } from "@/lib/errors";
import { isScmKind, scmFor, SCM_LABEL } from "@/lib/scm";
import type { MergeRequestFile } from "@/lib/scm/types";
import { getClaudeAgentConfig, getImplementationConfig, getReviewConfig } from "@/lib/settings";
import { runRegistry, type RunEvent } from "@/lib/agent/events";
import { buildEnv, openClaudeSession, spechubMcpServer, TOOL_PREFIX } from "@/lib/agent/engines/claude-agent-sdk";
import { summarizeArgs, thinkingToEffort } from "@/lib/agent/engines/shared";
import type { AgentSession } from "@/lib/agent/engines/types";
import { SECRET_ENV_VARS } from "@/lib/impl/checks";
import { allowAll } from "@/lib/impl/policy";
import { git } from "@/lib/impl/git";
import { buildPriorFindings, needsAssessment, outcomeCounts, parsePrior, previousReviewText } from "./followup";
import { createReviewPolicyHook } from "./policy";
import { buildReviewPrompt, buildReviewSystemAppend, SUBMIT_REMINDER } from "./prompts";
import { publishReview } from "./publish";
import { copySkill, resolveSkill } from "./skills";
import { createReviewTools, type ReviewToolContext } from "./tools";
import { prepareReviewRepo, removeReviewDir, reviewDir } from "./workspace";

const execFileAsync = promisify(execFile);
const REVIEW_MAX_TURNS =Number(process.env.SPECHUB_REVIEW_MAX_TURNS ?? 200);
/** Max size of the diff snapshot stored with a review; the largest patches are dropped beyond it. */
const MAX_DIFF_JSON = 3 * 1024 * 1024;

let isolationProbe: Promise<boolean> | undefined;

/**
 * CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 makes Claude Code run every Bash command through bubblewrap on Linux. In a
 * container without unprivileged user namespaces (Docker's default seccomp profile) bwrap cannot start, so every
 * Bash call fails – the reviewer then cannot even run `git diff`. Probe once whether bwrap works.
 */
function subprocessIsolationAvailable(): Promise<boolean> {
  if (process.platform !== "linux") return Promise.resolve(true);
  isolationProbe ??= execFileAsync("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--unshare-pid", "true"], { timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  return isolationProbe;
}

/** Key of review runs in the shared run registry (implementation runs use the spec change id). */
export const reviewRunKey = (reviewId: string) => `review:${reviewId}`;

export function storeDiff(files: MergeRequestFile[]): string {
  const copy = files.map((f) => ({ ...f }));
  let json = JSON.stringify(copy);
  const bySize = [...copy].sort((a, b) => (b.patch?.length ?? 0) - (a.patch?.length ?? 0));
  for (const f of bySize) {
    if (json.length <= MAX_DIFF_JSON) break;
    f.patch = null;
    json = JSON.stringify(copy);
  }
  return json;
}

/** Executes one review run in the background. Never throws – all outcomes are persisted. */
export async function executeReview(p: { reviewId: string; signal: AbortSignal }): Promise<void> {
  const key = reviewRunKey(p.reviewId);
  const emit = (e: RunEvent) => runRegistry.emit(key, e);
  const now = () => new Date().toISOString();
  const status = (message: string) => emit({ type: "status", message, at: now() });
  emit({ type: "run_start", runId: p.reviewId, kind: "REVIEW", at: now() });

  let session: AgentSession | undefined;
  try {
    const review = await db.codeReview.findUniqueOrThrow({ where: { id: p.reviewId } });
    if (!isScmKind(review.provider)) throw new AppError(`Unknown provider "${review.provider}".`);
    const scm = await scmFor(review.provider);
    const label = review.provider === "gitlab" ? `merge request !${review.number}` : `pull request #${review.number}`;

    status(`Loading ${label} of ${review.repository} (${SCM_LABEL[review.provider]})`);
    const mr = await scm.getMergeRequest(review.repository, review.number);
    const files = await scm.getMergeRequestFiles(review.repository, review.number);
    if (!files.length) throw new AppError(`The ${label} has no changes.`, 409);
    await db.codeReview.update({
      where: { id: review.id },
      data: {
        title: mr.title,
        url: mr.url,
        author: mr.author,
        sourceBranch: mr.sourceBranch,
        targetBranch: mr.targetBranch,
        headSha: mr.headSha,
        baseSha: mr.baseSha,
        startSha: mr.startSha,
        diffJson: storeDiff(files),
      },
    });
    const additions = files.reduce((n, f) => n + f.additions, 0);
    const deletions = files.reduce((n, f) => n + f.deletions, 0);
    status(`${files.length} changed file${files.length === 1 ? "" : "s"}, +${additions} −${deletions} (${mr.sourceBranch} @ ${mr.headSha.slice(0, 8)} → ${mr.targetBranch})`);

    // Follow-up review: findings of the previous review + the discussion on the PR/MR.
    let followUp: ReviewToolContext["followUp"];
    let previousHeadSha: string | null = null;
    let previousRating: number | null = null;
    if (review.previousReviewId) {
      const previous = await db.codeReview.findUnique({ where: { id: review.previousReviewId }, include: { comments: true } });
      if (!previous) {
        status("The previous review was deleted – running an independent review.");
      } else {
        previousHeadSha = review.previousHeadSha ?? previous.headSha;
        previousRating = previous.rating;
        status(`Follow-up of the review from ${previous.startedAt.toLocaleString()} (${previous.rating ?? "–"}/10, head ${previousHeadSha.slice(0, 8)})`);
        let threads = null;
        let threadsError: string | null = null;
        try {
          threads = await scm.listMergeRequestThreads(review.repository, review.number, mr.url);
        } catch (err) {
          threadsError = errorMessage(err);
          status(`The discussion on the ${label} could not be loaded: ${threadsError}`);
        }
        // Still open and published in the previous (follow-up) review – unpublished ones were re-added as its comments.
        const carried = parsePrior(previous.priorJson).filter((f) => f.outcome === "open" && f.status === "PUBLISHED");
        const { findings, discussion } = buildPriorFindings(previous.comments, threads, carried);
        const replies = findings.reduce((n, f) => n + f.replies.length, 0);
        status(
          `${findings.filter(needsAssessment).length} previous finding${findings.filter(needsAssessment).length === 1 ? "" : "s"} to re-check · ${replies} repl${replies === 1 ? "y" : "ies"} on them · ${discussion.length} other discussion thread${discussion.length === 1 ? "" : "s"}`,
        );
        const save = async () => {
          await db.codeReview.update({ where: { id: review.id }, data: { priorJson: JSON.stringify(findings) } });
        };
        await save();
        followUp = { findings, save, text: previousReviewText({ previous, findings, discussion, threadsError, provider: review.provider }) };
      }
    }

    const cfg = await getClaudeAgentConfig();
    const reviewCfg = await getReviewConfig();
    const implCfg = await getImplementationConfig();
    const skill = await resolveSkill(review.skill);

    const root = reviewDir(review.id);
    const repoDir = path.join(root, "repo");
    const skillDir = path.join(root, "skill");
    status(`Preparing the read-only workspace (merge base ${mr.baseSha.slice(0, 8)} + head ${mr.headSha.slice(0, 8)})`);
    const local = await prepareReviewRepo({
      scm,
      fullName: review.repository,
      baseSha: mr.baseSha,
      headSha: mr.headSha,
      targetBranch: mr.targetBranch,
      sourceBranch: mr.sourceBranch,
      dir: repoDir,
      previousHeadSha,
    });
    if (local.previous?.state === "available") {
      const stat = (await git(repoDir, ["diff", "--shortstat", "review-previous", "HEAD"]).catch(() => ({ stdout: "" }))).stdout.trim();
      status(`Since the previous review (${local.previous.sha.slice(0, 8)} → ${mr.headSha.slice(0, 8)}): ${stat || "no file changes"}`);
    } else if (local.previous?.state === "same") {
      status("No new commits since the previous review – re-checking the findings against the discussion");
    } else if (local.previous?.state === "missing") {
      status(`The previously reviewed head ${local.previous.sha.slice(0, 8)} is no longer available (force-push?) – no incremental diff`);
    }
    await copySkill(skill, skillDir);
    const skillFiles = (await fs.readdir(skillDir, { recursive: true, withFileTypes: true }).catch(() => []))
      .filter((e) => e.isFile())
      .map((e) => path.relative(skillDir, path.join(e.parentPath, e.name)))
      .sort()
      .slice(0, 40);
    status(`Review skill: ${skill.name} (${skill.source})`);
    if (p.signal.aborted) throw new Error("Cancelled by user.");

    const state = { submitted: false };
    const tools = createReviewTools({ reviewId: review.id, mr, files, status, state, followUp });

    const env = buildEnv(cfg);
    for (const k of SECRET_ENV_VARS) {
      const neededByClaude =
        (cfg.authType === "api-key" && k === "ANTHROPIC_API_KEY") ||
        (cfg.authType === "oauth-token" && k === "CLAUDE_CODE_OAUTH_TOKEN") ||
        (cfg.authType === "environment" && ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "AWS_BEARER_TOKEN_BEDROCK"].includes(k));
      if (!neededByClaude) delete env[k];
    }
    // Without bwrap the scrub is skipped: SpecHub already removed every secret above except Claude's own credential,
    // and the policy hook blocks env/printenv, /proc and $VAR access to it.
    const isolated = await subprocessIsolationAvailable();
    if (!isolated) status("Shell isolation (bubblewrap) is not available here – Bash runs without it, restricted by the read-only policy");
    Object.assign(env, {
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: isolated ? "1" : "0",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
      DISABLE_AUTOUPDATER: "1",
      GIT_PAGER: "cat",
      PAGER: "cat",
      CI: "1",
    });
    delete env.NODE_ENV;

    const rel = (v: unknown) => {
      const s = String(v ?? "");
      return s.startsWith(root + path.sep) ? s.slice(root.length + 1) : s;
    };
    const describeTool = (name: string, input: Record<string, unknown>) => {
      switch (name) {
        case "Bash":
          return String(input.command ?? "").split("\n")[0].slice(0, 200);
        case "Read":
          return rel(input.file_path);
        case "Grep":
          return `${String(input.pattern ?? "")}${input.path ? ` in ${rel(input.path)}` : ""}${input.glob ? ` (${String(input.glob)})` : ""}`.slice(0, 200);
        case "Glob":
          return `${String(input.pattern ?? "")}${input.path ? ` in ${rel(input.path)}` : ""}`;
        case "add_review_comment":
          return `${String(input.severity ?? "")} ${String(input.path ?? "")}:${String(input.line ?? "")} ${String(input.title ?? "")}`.slice(0, 200);
        case "assess_previous_finding":
          return `${String(input.finding_id ?? "")} → ${String(input.outcome ?? "")}`;
        case "submit_review":
          return `${String(input.rating ?? "?")}/10 ${String(input.verdict ?? "")}`;
        default:
          return summarizeArgs(name, input);
      }
    };

    const model = reviewCfg.model;
    const effort = thinkingToEffort(reviewCfg.thinkingLevel);
    status(`Starting the review agent (${model}, effort ${effort})`);
    const agent = openClaudeSession({
      cfg,
      maxTurns: REVIEW_MAX_TURNS,
      emit,
      describeTool,
      options: {
        model,
        env,
        cwd: repoDir,
        additionalDirectories: [skillDir],
        tools: ["Read", "Grep", "Glob", "Bash"],
        allowedTools: tools.map((t) => TOOL_PREFIX + t.name),
        mcpServers: { spechub: spechubMcpServer(tools) },
        strictMcpConfig: true,
        // The repository under review is untrusted: never load its .claude/settings.json (hooks!), skills or MCP servers.
        settingSources: [],
        settings: { disableClaudeAiConnectors: true },
        skills: [],
        persistSession: false,
        permissionMode: "default",
        canUseTool: allowAll,
        hooks: { PreToolUse: [{ hooks: [createReviewPolicyHook({ root })] }] },
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: buildReviewSystemAppend({
            mr,
            repoDir,
            skill,
            skillDir,
            skillFiles,
            targetBranch: local.targetBranch,
            sourceBranch: local.sourceBranch,
            followUp: followUp && local.previous ? { previousHeadSha: local.previous.sha, previousRating, workspace: local.previous.state } : null,
          }),
        },
        ...(implCfg.sandbox
          ? { sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, network: { allowedDomains: [] } } }
          : {}),
        maxTurns: REVIEW_MAX_TURNS,
        effort,
        includePartialMessages: true,
      },
    });
    session = agent;
    await db.codeReview.update({ where: { id: review.id }, data: { model: `anthropic/${model}` } });
    const onAbort = () => agent.abort();
    p.signal.addEventListener("abort", onAbort);

    await agent.prompt(buildReviewPrompt(mr, files, followUp?.text));
    if (p.signal.aborted) throw new Error("Cancelled by user.");
    if (!state.submitted) {
      status("The agent finished without submit_review – asking for the summary and rating");
      await agent.prompt(SUBMIT_REMINDER);
      if (p.signal.aborted) throw new Error("Cancelled by user.");
    }
    p.signal.removeEventListener("abort", onAbort);

    const fresh = await db.codeReview.findUniqueOrThrow({ where: { id: review.id } });
    if (!state.submitted) status("No rating was submitted – the agent's last answer is used as the summary.");
    await db.codeReview.update({
      where: { id: review.id },
      data: {
        status: "SUCCEEDED",
        summary: fresh.summary ?? (agent.lastText().trim() || null),
        finishedAt: new Date(),
        costUsd: agent.costUsd?.() ?? null,
        error: null,
      },
    });
    const count = await db.reviewComment.count({ where: { reviewId: review.id } });
    status(`Review finished: ${count} comment${count === 1 ? "" : "s"}${fresh.rating ? `, rating ${fresh.rating}/10` : ""}`);
    if (followUp) status(`Previous findings: ${outcomeCounts(followUp.findings) || "none assessed"}`);

    if (review.autoPublish) {
      try {
        status(`Publishing the comments and the summary to the ${label}`);
        const res = await publishReview(review.id, { summary: true });
        status(`Published ${res.published} comment${res.published === 1 ? "" : "s"}${res.asNote ? ` (${res.asNote} as general notes)` : ""} and the summary${res.failed.length ? ` – ${res.failed.length} failed` : ""}`);
      } catch (err) {
        status(`Publishing failed: ${errorMessage(err)} – publish manually from SpecHub.`);
      }
    }
    emit({ type: "done", status: "SUCCEEDED", at: now() });
  } catch (err) {
    const cancelled = p.signal.aborted;
    const message = cancelled ? "Cancelled by user." : errorMessage(err);
    try {
      await db.codeReview.update({
        where: { id: p.reviewId },
        data: { status: cancelled ? "CANCELLED" : "FAILED", error: message, finishedAt: new Date(), costUsd: session?.costUsd?.() ?? null },
      });
    } catch (persistErr) {
      console.error("[spechub] failed to persist review failure", persistErr);
    }
    emit({ type: "done", status: cancelled ? "CANCELLED" : "FAILED", error: message, at: now() });
  } finally {
    await session?.close().catch((err) => console.error("[spechub] failed to close review session", err));
    await removeReviewDir(p.reviewId).catch(() => null);
  }
}
