import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import {
  createSdkMcpServer,
  query,
  tool,
  type McpSdkServerConfigWithInstance,
  type Options,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { AppError, errorMessage } from "@/lib/errors";
import { dataDir } from "@/lib/paths";
import { getClaudeAgentConfig, type ClaudeAgentConfig } from "@/lib/settings";
import type { ToolDef } from "../../tools/types";
import { summarizeArgs, summarizeText, thinkingToEffort } from "../shared";
import { AgentBudgetError, AgentTurnLimitError, type AgentEngine, type AgentModelInfo, type AgentSession, type AgentSessionOptions } from "../types";

/** Name of the in-process MCP server; tools are exposed to Claude as mcp__spechub__<tool>. */
export const MCP_SERVER = "spechub";
export const TOOL_PREFIX = `mcp__${MCP_SERVER}__`;

/** In-process MCP server with SpecHub tools (exposed as mcp__spechub__<name>). */
export function spechubMcpServer(tools: ToolDef[]): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: MCP_SERVER, version: "1.0.0", tools: tools.map(toSdkTool), alwaysLoad: true });
}
const CLIENT_APP = "spechub/0.1.0";
const STDERR_TAIL_LINES = 20;

export const CLAUDE_AGENT_DEFAULT_MODEL = "claude-opus-5-5";

/** Suggested models (any Claude model id or alias such as "opus" / "sonnet" is accepted). */
export const CLAUDE_AGENT_MODELS: AgentModelInfo[] = [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", reasoning: true, contextWindow: 1_000_000 },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoning: true, contextWindow: 1_000_000 },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", reasoning: true, contextWindow: 1_000_000 },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", reasoning: true, contextWindow: 1_000_000 },
];

/**
 * Environment for the Claude Code subprocess. Credentials from Settings override the server
 * environment; the competing variables are removed because an API key outranks an OAuth token.
 */
export function buildEnv(cfg: ClaudeAgentConfig): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: CLIENT_APP };
  // When the Next.js server itself was started from a Claude Code terminal.
  delete env.CLAUDECODE;
  // Never pull the organisation's claude.ai connectors into a server-side agent.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  if (cfg.authType === "api-key") {
    env.ANTHROPIC_API_KEY = cfg.token ?? undefined;
    delete env.ANTHROPIC_AUTH_TOKEN;
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
  } else if (cfg.authType === "oauth-token") {
    env.CLAUDE_CODE_OAUTH_TOKEN = cfg.token ?? undefined;
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  if (cfg.baseUrl) env.ANTHROPIC_BASE_URL = cfg.baseUrl;
  return env;
}

async function workDir(): Promise<string> {
  // Built-in file tools are disabled; the cwd only has to exist and contain nothing project specific.
  const dir = path.join(dataDir(), "claude-agent");
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** Options shared by spec runs and the connection test: isolated from any local Claude Code setup. */
async function baseOptions(cfg: ClaudeAgentConfig): Promise<Options> {
  const effort = thinkingToEffort(cfg.thinkingLevel);
  return {
    model: cfg.model,
    env: buildEnv(cfg),
    cwd: await workDir(),
    tools: [], // no Bash/Read/Write/… – the agent only gets SpecHub's tools
    settingSources: [], // ignore ~/.claude and project settings, hooks, CLAUDE.md
    settings: { disableClaudeAiConnectors: true },
    skills: [],
    strictMcpConfig: true,
    persistSession: false,
    permissionMode: "dontAsk", // anything not in allowedTools is denied
    effort,
  };
}

export function toSdkTool(def: ToolDef) {
  return tool(
    def.name,
    def.description,
    def.shape,
    async (args, extra) => {
      const signal = (extra as { signal?: AbortSignal } | undefined)?.signal;
      try {
        const out = await def.execute(args as never, signal);
        return { content: [{ type: "text" as const, text: out.text }] };
      } catch (err) {
        return { content: [{ type: "text" as const, text: errorMessage(err) }], isError: true };
      }
    },
    { annotations: { title: def.label, readOnlyHint: !def.sequential }, alwaysLoad: true },
  );
}

function userMessage(text: string): SDKUserMessage {
  return { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
}

/** Push-based async iterable used as streaming input, so one session can receive several prompts. */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiters: ((r: IteratorResult<SDKUserMessage>) => void)[] = [];
  private closed = false;

  push(m: SDKUserMessage) {
    const w = this.waiters.shift();
    if (w) w({ value: m, done: false });
    else this.items.push(m);
  }

  close() {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item) return Promise.resolve({ value: item, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : ""))
    .join("\n");
}

const toolName = (name: string) => (name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name);

const AUTH_LABEL: Record<ClaudeAgentConfig["authType"], string> = {
  "api-key": "Anthropic API key",
  "oauth-token": "Claude OAuth token",
  environment: "server environment",
};

/** apiKeySource only reports API keys ("none" for OAuth tokens), so combine it with the configured auth type. */
function credentialLabel(cfg: ClaudeAgentConfig, apiKeySource: string | undefined): string {
  if (!apiKeySource || apiKeySource === "none") return AUTH_LABEL[cfg.authType];
  return `${AUTH_LABEL[cfg.authType]} (${apiKeySource})`;
}

function withStderr(message: string, stderr: string[]): string {
  const tail = stderr.slice(-5).join("\n").trim();
  return tail ? `${message}\n${tail}` : message;
}

export interface ClaudeSessionSpec {
  cfg: ClaudeAgentConfig;
  /** Complete query options except prompt / abortController / stderr. */
  options: Options;
  maxTurns: number;
  emit: AgentSessionOptions["emit"];
  /** Renders tool arguments for the activity log (default: summarizeArgs). */
  describeTool?: (name: string, input: Record<string, unknown>) => string;
  /** Called for every tool call of the main agent (e.g. to report changed files). */
  onToolUse?: (name: string, input: Record<string, unknown>) => void;
}

/** Opens a streaming-input Claude Code session. Shared by the spec engine (isolated) and implementation runs (coding tools). */
export function openClaudeSession(spec: ClaudeSessionSpec): AgentSession {
  const { cfg, emit } = spec;
  const stderr: string[] = [];
  const abortController = new AbortController();
  const input = new InputQueue();
  const toolNames = new Map<string, string>(); // tool_use_id → tool name
  const userStderr = spec.options.stderr;

  const q = query({
    prompt: input,
    options: {
      ...spec.options,
      abortController,
      stderr: (data) => {
        stderr.push(...data.split("\n").filter(Boolean));
        if (stderr.length > STDERR_TAIL_LINES) stderr.splice(0, stderr.length - STDERR_TAIL_LINES);
        userStderr?.(data);
      },
    },
  });
  const messages = q[Symbol.asyncIterator]();
  let lastText = "";
  let model = `anthropic/${spec.options.model ?? cfg.model}`;
  let cost: number | null = null;
  const describe = spec.describeTool ?? summarizeArgs;

  const handle = (m: SDKMessage) => {
    switch (m.type) {
      case "system":
        if (m.subtype === "init") {
          model = `anthropic/${m.model}`;
          emit({ type: "status", message: `Claude Agent SDK ready (${m.model}, credentials: ${credentialLabel(cfg, m.apiKeySource)})`, at: new Date().toISOString() });
        } else if (m.subtype === "compact_boundary") {
          emit({ type: "status", message: "Context compacted (long run) – continuing", at: new Date().toISOString() });
        }
        break;
      case "stream_event": {
        if (m.parent_tool_use_id) break;
        const ev = m.event;
        if (ev.type === "content_block_delta") {
          if (ev.delta.type === "text_delta") emit({ type: "text", delta: ev.delta.text });
          else if (ev.delta.type === "thinking_delta") emit({ type: "thinking" });
        }
        break;
      }
      case "assistant": {
        if (m.parent_tool_use_id) break;
        const content = m.message.content;
        if (!m.error && content.some((c) => c.type === "text")) emit({ type: "text", delta: "\n\n" });
        for (const c of content) {
          if (c.type !== "tool_use") continue;
          const name = toolName(c.name);
          const args = (c.input ?? {}) as Record<string, unknown>;
          toolNames.set(c.id, name);
          emit({ type: "tool_start", id: c.id, name, args: describe(name, args), at: new Date().toISOString() });
          spec.onToolUse?.(name, args);
        }
        break;
      }
      case "user": {
        const content = m.message.content;
        if (!Array.isArray(content)) break;
        for (const c of content) {
          if (c.type !== "tool_result" || !toolNames.has(c.tool_use_id)) continue;
          emit({ type: "tool_end", id: c.tool_use_id, name: toolNames.get(c.tool_use_id) ?? "tool", isError: !!c.is_error, summary: summarizeText(blockText(c.content)) });
        }
        break;
      }
      case "result":
        if (typeof m.total_cost_usd === "number" && m.total_cost_usd > 0) cost = m.total_cost_usd;
        break;
    }
  };

  return {
    get model() {
      return model;
    },
    async prompt(text) {
      input.push(userMessage(text));
      for (;;) {
        let next: IteratorResult<SDKMessage, void>;
        try {
          next = await messages.next();
        } catch (err) {
          throw new Error(withStderr(`Claude Agent SDK: ${errorMessage(err)}`, stderr));
        }
        if (next.done) throw new Error(withStderr("Claude Agent SDK session ended unexpectedly.", stderr));
        const m = next.value;
        handle(m);
        if (m.type !== "result") continue;
        if (m.subtype === "success") {
          if (m.is_error) throw new Error(`LLM error: ${m.result || m.stop_reason || "unknown error"}`);
          lastText = m.result;
          return;
        }
        if (m.subtype === "error_max_turns") throw new AgentTurnLimitError(spec.maxTurns);
        if (m.subtype === "error_max_budget_usd") throw new AgentBudgetError(spec.options.maxBudgetUsd);
        throw new Error(withStderr(`LLM error (${m.subtype}): ${m.errors.join("; ") || "unknown error"}`, stderr));
      }
    },
    lastText: () => lastText,
    costUsd: () => cost,
    abort: () => abortController.abort(),
    async close() {
      input.close();
      q.close();
    },
  };
}

/**
 * Claude Agent SDK (Claude Code harness as a library). Authenticates with an Anthropic API key,
 * a Claude OAuth token (`claude setup-token`, e.g. for Team/Enterprise seats) or the server environment.
 */
export const claudeAgentSdkEngine: AgentEngine = {
  id: "claude-agent-sdk",
  label: "Claude Agent SDK",

  async createSession(o: AgentSessionOptions): Promise<AgentSession> {
    const cfg = await getClaudeAgentConfig();
    return openClaudeSession({
      cfg,
      maxTurns: o.maxTurns,
      emit: o.emit,
      options: {
        ...(await baseOptions(cfg)),
        ...(o.cwd ? { cwd: o.cwd } : {}),
        systemPrompt: o.systemPrompt,
        mcpServers: { [MCP_SERVER]: createSdkMcpServer({ name: MCP_SERVER, version: "1.0.0", tools: o.tools.map(toSdkTool), alwaysLoad: true }) },
        allowedTools: o.tools.map((t) => TOOL_PREFIX + t.name),
        maxTurns: o.maxTurns,
        includePartialMessages: true,
      },
    });
  },

  async test() {
    const cfg = await getClaudeAgentConfig();
    const stderr: string[] = [];
    let source = "";
    let model = cfg.model;
    const q = query({
      prompt: "Reply with the single word OK.",
      options: {
        ...(await baseOptions(cfg)),
        maxTurns: 1,
        allowedTools: [],
        stderr: (data) => {
          stderr.push(...data.split("\n").filter(Boolean));
          if (stderr.length > STDERR_TAIL_LINES) stderr.splice(0, stderr.length - STDERR_TAIL_LINES);
        },
      },
    });
    try {
      for await (const m of q) {
        if (m.type === "system" && m.subtype === "init") {
          source = m.apiKeySource;
          model = m.model;
        }
        if (m.type !== "result") continue;
        if (m.subtype !== "success" || m.is_error) {
          const msg = m.subtype === "success" ? m.result : m.errors.join("; ");
          throw new AppError(withStderr(`Claude Agent SDK error: ${msg || m.subtype}`, stderr), 502);
        }
        return { model: `anthropic/${model}`, reply: m.result.trim().slice(0, 200), detail: `credentials: ${credentialLabel(cfg, source)}` };
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(withStderr(`Claude Agent SDK: ${errorMessage(err)}`, stderr), 502);
    } finally {
      q.close();
    }
    throw new AppError(withStderr("Claude Agent SDK returned no result.", stderr), 502);
  },
};
