import { json } from "@/lib/api/handler";
import { validateChange } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

export const POST = json(async (_req: Request, ctx: RouteContext<"/api/tickets/[key]/spec/validate">) => {
  const { key } = await ctx.params;
  return { validation: await validateChange(key) };
});
