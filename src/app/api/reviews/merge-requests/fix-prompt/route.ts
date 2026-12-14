import { json } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { fixPrompt } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** ?provider=github|gitlab&repo=<full path>&number=<n> – prompt for Claude Code with the open review comments (no agent review needed). */
export const GET = json(async (req: Request) => {
  const url = new URL(req.url);
  const repo = url.searchParams.get("repo");
  if (!repo) throw new AppError("repo is required.");
  return { prompt: await fixPrompt(url.searchParams.get("provider"), repo, url.searchParams.get("number")) };
});
