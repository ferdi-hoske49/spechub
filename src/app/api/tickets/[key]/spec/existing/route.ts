import { json } from "@/lib/api/handler";
import { detectExistingForTicket } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Detects specs and branches in the repository that clearly belong to this ticket. */
export const GET = json(async (_req: Request, ctx: RouteContext<"/api/tickets/[key]/spec/existing">) => {
  const { key } = await ctx.params;
  return detectExistingForTicket(key);
});
