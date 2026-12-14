import { json, readJson } from "@/lib/api/handler";
import { updateReviewComment } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Body: { status?: "DRAFT" | "DISCARDED", title?, body?, suggestion? } */
export const PATCH = json(async (req: Request, ctx: RouteContext<"/api/reviews/[id]/comments/[commentId]">) => {
  const { id, commentId } = await ctx.params;
  return updateReviewComment(id, commentId, await readJson(req));
});
