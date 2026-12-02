import { json, readJson } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { importExisting } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

export const POST = json(async (req: Request, ctx: RouteContext<"/api/tickets/[key]/spec/import">) => {
  const { key } = await ctx.params;
  const b = await readJson<{ ref?: string; path?: string }>(req);
  if (!b.ref || !b.path) throw new AppError("ref and path are required.");
  return { id: await importExisting(key, { ref: b.ref, path: b.path }) };
});
