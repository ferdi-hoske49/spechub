import { completeSimple } from "@mariozechner/pi-ai";
import { json } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { apiKeyFor, applyProviderEnvironment, resolveModel } from "@/lib/agent/model";
import { getLlmConfig } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Sends a tiny prompt with the saved LLM configuration. */
export const POST = json(async () => {
  const cfg = await getLlmConfig();
  const model = resolveModel(cfg);
  applyProviderEnvironment(cfg);
  const started = Date.now();
  const res = await completeSimple(
    model,
    { messages: [{ role: "user", content: "Reply with the single word OK.", timestamp: Date.now() }] },
    { apiKey: apiKeyFor(cfg), maxTokens: 64 },
  );
  if (res.stopReason === "error") throw new AppError(`LLM error: ${res.errorMessage ?? "unknown"}`, 502);
  const text = res.content
    .filter((c) => c.type === "text")
    .map((c) => (c as { text: string }).text)
    .join("")
    .trim();
  return { ok: true, model: `${model.provider}/${model.id}`, reply: text.slice(0, 200), ms: Date.now() - started };
});
