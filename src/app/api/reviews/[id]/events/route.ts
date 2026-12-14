import { runRegistry, type RunEvent } from "@/lib/agent/events";
import { db } from "@/lib/db";
import { reviewRunKey } from "@/lib/review/runtime";

export const dynamic = "force-dynamic";

/** Server-Sent Events stream of a review run (replays the buffered events of the run). */
export async function GET(req: Request, ctx: RouteContext<"/api/reviews/[id]/events">) {
  const { id } = await ctx.params;
  const review = await db.codeReview.findUnique({ where: { id }, select: { id: true } });
  if (!review) return new Response("Not found", { status: 404 });
  const key = reviewRunKey(review.id);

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
      const { replay, unsubscribe } = runRegistry.subscribe(key, send);
      for (const e of replay) send(e);
      send({ type: "replay_end", active: runRegistry.isActive(key) });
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
