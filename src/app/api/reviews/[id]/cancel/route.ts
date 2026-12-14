import { json } from "@/lib/api/handler";
import { cancelReview } from "@/lib/review/service";

export const dynamic = "force-dynamic";

export const POST = json(async (_req: Request, ctx: RouteContext<"/api/reviews/[id]/cancel">) => cancelReview((await ctx.params).id));
