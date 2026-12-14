import { json } from "@/lib/api/handler";
import { reviewFixPrompt } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** The review's open findings as a prompt for Claude Code. */
export const GET = json(async (_req: Request, ctx: RouteContext<"/api/reviews/[id]/fix-prompt">) => ({ prompt: await reviewFixPrompt((await ctx.params).id) }));
