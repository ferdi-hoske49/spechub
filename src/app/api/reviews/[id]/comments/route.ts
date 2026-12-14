import { json, readJson } from "@/lib/api/handler";
import { addManualComment } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Body: { path, line, startLine?, side?: "new" | "old", severity?, title?, body, suggestion? } – a comment written by the human reviewer. */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/reviews/[id]/comments">) => {
  const { id } = await ctx.params;
  return addManualComment(id, await readJson(req));
});
