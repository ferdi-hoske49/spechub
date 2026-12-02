import { json } from "@/lib/api/handler";
import { discardChange, getChangeView } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

type Ctx = RouteContext<"/api/tickets/[key]/spec">;

export const GET = json(async (_req: Request, ctx: Ctx) => {
  const { key } = await ctx.params;
  return { change: await getChangeView(key) };
});

/** Discards the local spec draft (never touches GitHub). */
export const DELETE = json(async (_req: Request, ctx: Ctx) => {
  const { key } = await ctx.params;
  await discardChange(key);
  return { ok: true };
});
