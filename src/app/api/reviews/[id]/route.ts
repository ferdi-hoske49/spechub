import { json } from "@/lib/api/handler";
import { deleteReview, getReviewView } from "@/lib/review/service";

export const dynamic = "force-dynamic";

export const GET = json(async (_req: Request, ctx: RouteContext<"/api/reviews/[id]">) => getReviewView((await ctx.params).id));

export const DELETE = json(async (_req: Request, ctx: RouteContext<"/api/reviews/[id]">) => deleteReview((await ctx.params).id));
