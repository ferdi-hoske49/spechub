import "server-only";
import { z } from "zod";
import { Agent, type AgentMessage, type AgentTool } from "@mariozechner/pi-agent-core";
import { completeSimple, type AssistantMessage, type TSchema, type ToolResultMessage } from "@mariozechner/pi-ai";
import { AppError } from "@/lib/errors";
import { getLlmConfig } from "@/lib/settings";
import type { ToolDef } from "../../tools/types";
import { summarizeArgs, summarizeText } from "../shared";
import { AgentTurnLimitError, type AgentEngine, type AgentSession, type AgentSessionOptions } from "../types";
import { apiKeyFor, applyProviderEnvironment, resolveModel } from "./model";

const MAX_CONTEXT_TOOL_CHARS = 350_000;

/** Adapts an engine-neutral tool to pi-agent-core (pi-ai validates plain JSON Schema as well as TypeBox). */
function toPiTool(def: ToolDef): AgentTool<TSchema, Record<string, unknown>> {
  const schema = z.object(def.shape);
  const parameters = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  delete parameters.$schema;
  return {
    name: def.name,
    label: def.label,
    description: def.description,
    parameters: parameters as unknown as TSchema,
    executionMode: def.sequential ? "sequential" : undefined,
    execute: async (_id, params, signal) => {
      const out = await def.execute(schema.parse(params), signal);
      return { content: [{ type: "text", text: out.text }], details: out.details ?? {} };
    },
  };
}

/** pi (pi-agent-core + pi-ai): many providers – Bedrock, Anthropic, OpenAI, Google, OpenAI-compatible, … */
export const piEngine: AgentEngine = {
  id: "pi",
  label: "Pi agent (multi-provider)",

  async createSession(o: AgentSessionOptions): Promise<AgentSession> {
    const llm = await getLlmConfig();
    const model = resolveModel(llm);
    applyProviderEnvironment(llm);

    const agent = new Agent({
      initialState: {
        systemPrompt: o.systemPrompt,
        model,
        thinkingLevel: (model.reasoning ? llm.thinkingLevel : "off") as never,
        tools: o.tools.map(toPiTool),
      },
      getApiKey: () => apiKeyFor(llm),
      transformContext: async (messages) => pruneToolResults(messages),
      toolExecution: "parallel",
      sessionId: o.runId,
    });

    let turns = 0;
    let turnLimitHit = false;
    agent.subscribe((event) => {
      switch (event.type) {
        case "message_update": {
          const ev = event.assistantMessageEvent;
          if (ev.type === "text_delta") o.emit({ type: "text", delta: ev.delta });
          else if (ev.type === "thinking_delta") o.emit({ type: "thinking" });
          break;
        }
        case "message_end":
          if (event.message.role === "assistant" && (event.message as AssistantMessage).content.some((c) => c.type === "text")) {
            o.emit({ type: "text", delta: "\n\n" });
          }
          break;
        case "tool_execution_start":
          o.emit({ type: "tool_start", id: event.toolCallId, name: event.toolName, args: summarizeArgs(event.toolName, event.args), at: new Date().toISOString() });
          break;
        case "tool_execution_end": {
          const r = event.result as { content?: { type: string; text?: string }[] } | undefined;
          const t = r?.content?.find((c) => c.type === "text")?.text ?? "";
          o.emit({ type: "tool_end", id: event.toolCallId, name: event.toolName, isError: event.isError, summary: summarizeText(t) });
          break;
        }
        case "turn_end":
          turns++;
          if (turns >= o.maxTurns) {
            turnLimitHit = true;
            agent.abort();
          }
          break;
      }
    });

    const assertOk = () => {
      if (turnLimitHit) throw new AgentTurnLimitError(o.maxTurns);
      const last = [...agent.state.messages].reverse().find((m) => m.role === "assistant") as AssistantMessage | undefined;
      if (agent.state.errorMessage) throw new Error(`LLM error: ${agent.state.errorMessage}`);
      if (last?.stopReason === "error") throw new Error(`LLM error: ${last.errorMessage ?? "unknown error"}`);
      if (last?.stopReason === "aborted") throw new Error("Agent run was aborted.");
    };

    return {
      model: `${model.provider}/${model.id}`,
      async prompt(text) {
        await agent.prompt(text);
        assertOk();
      },
      lastText: () => lastAssistantText(agent.state.messages),
      abort: () => agent.abort(),
      async close() {},
    };
  },

  async test() {
    const cfg = await getLlmConfig();
    const model = resolveModel(cfg);
    applyProviderEnvironment(cfg);
    const res = await completeSimple(
      model,
      { messages: [{ role: "user", content: "Reply with the single word OK.", timestamp: Date.now() }] },
      { apiKey: apiKeyFor(cfg), maxTokens: 64 },
    );
    if (res.stopReason === "error") throw new AppError(`LLM error: ${res.errorMessage ?? "unknown"}`, 502);
    const reply = res.content
      .filter((c) => c.type === "text")
      .map((c) => (c as { text: string }).text)
      .join("")
      .trim();
    return { model: `${model.provider}/${model.id}`, reply };
  },
};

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
