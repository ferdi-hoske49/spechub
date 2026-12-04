import { json } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { implementationFileDiff } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

/** ?repo=<provider:fullName>&path=<file> – unified diff of one file of the implementation workspace. */
export const GET = json(async (req: Request, ctx: RouteContext<"/api/projects/[projectId]/tickets/[key]/spec/implement/diff">) => {
  const { projectId, key } = await ctx.params;
  const url = new URL(req.url);
  const repo = url.searchParams.get("repo");
  const file = url.searchParams.get("path");
  if (!repo || !file) throw new AppError("repo and path are required.");
  return implementationFileDiff(projectId, key, repo, file);
});
