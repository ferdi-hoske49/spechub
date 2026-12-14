import { json } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { getMergeRequestView } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** ?provider=github|gitlab&repo=<full path>&number=<n> – PR/MR details, changed files with diff, reviews. */
export const GET = json(async (req: Request) => {
  const url = new URL(req.url);
  const repo = url.searchParams.get("repo");
  if (!repo) throw new AppError("repo is required.");
  return getMergeRequestView(url.searchParams.get("provider"), repo, url.searchParams.get("number"));
});
