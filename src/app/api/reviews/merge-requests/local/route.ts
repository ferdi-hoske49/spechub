import { json } from "@/lib/api/handler";
import { mergeRequestLocal } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** ?provider=github|gitlab&repo=<full path>&number=<n> – the source branch in the local clone (or a worktree of it). */
export const GET = json(async (req: Request) => {
  const url = new URL(req.url);
  return mergeRequestLocal({ provider: url.searchParams.get("provider"), repository: url.searchParams.get("repo"), number: url.searchParams.get("number") });
});
