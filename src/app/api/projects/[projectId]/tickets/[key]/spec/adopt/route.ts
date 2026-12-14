import { json } from "@/lib/api/handler";
import { adoptExisting } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** Takes over a ticket that was started without SpecHub (ticket branch + specs + pull/merge request) as a published change. */
export const POST = json(async (_req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/adopt">) => {
  const { projectId, key } = await ctx.params;
  return adoptExisting(projectId, key);
});
