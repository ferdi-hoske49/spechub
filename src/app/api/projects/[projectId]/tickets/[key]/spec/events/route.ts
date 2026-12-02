import { runRegistry, type RunEvent } from "@/lib/agent/events";
import { findChange } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Server-Sent Events stream of the agent run for this ticket (replays the buffered events of the current/last run). */
export async function GET(req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/events">) {
  const { projectId, key } = await ctx.params;
  const change = await findChange(projectId, key).catch(() => null);
  if (!change) return new Response("Not found", { status: 404 });

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (e: RunEvent | { type: "ping" } | { type: "replay_end"; active: boolean }) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          cleanup();
        }
      };
      const { replay, unsubscribe } = runRegistry.subscribe(change.id, send);
      for (const e of replay) send(e);
      send({ type: "replay_end", active: runRegistry.isActive(change.id) });
      const ping = setInterval(() => send({ type: "ping" }), 15_000);
      cleanup = () => {
        clearInterval(ping);
        unsubscribe();
      };
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
