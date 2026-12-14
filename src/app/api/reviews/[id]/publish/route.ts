import { json, readJson } from "@/lib/api/handler";
import { publish } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Body: { commentIds?: string[] (default: all drafts), summary?: boolean (default true) } */
export const POST = json(async (req: Request, ctx: RouteContext<"/api/reviews/[id]/publish">) => publish((await ctx.params).id, await readJson(req)));
