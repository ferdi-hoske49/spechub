import { json, readJson } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { getMergeRequestDiscussion, resolveMergeRequestThread } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** ?provider=github|gitlab&repo=<full path>&number=<n> – comment threads on the PR/MR (colleagues' comments and replies). */
export const GET = json(async (req: Request) => {
  const url = new URL(req.url);
  const repo = url.searchParams.get("repo");
  if (!repo) throw new AppError("repo is required.");
  return getMergeRequestDiscussion(url.searchParams.get("provider"), repo, url.searchParams.get("number"));
});

/** Body: { provider, repository, number, threadId, resolved? (default true) } – resolves or reopens a thread on the PR/MR. */
export const POST = json(async (req: Request) => resolveMergeRequestThread(await readJson(req)));
