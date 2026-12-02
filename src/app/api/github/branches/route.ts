import { json, readJson } from "@/lib/api/handler";
import { githubFromSettings, listBranches, parseRepo } from "@/lib/github/client";
import { AppError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export const POST = json(async (req: Request) => {
  const b = await readJson<{ githubApiUrl?: string; githubToken?: string; repository?: string }>(req);
  const { octokit, cfg } = await githubFromSettings({
    apiUrl: b.githubApiUrl?.trim() || undefined,
    token: b.githubToken?.trim() || undefined,
  });
  const repository = b.repository?.trim() || cfg.repository;
  if (!repository) throw new AppError("No repository given.");
  return { branches: await listBranches(octokit, parseRepo(repository)) };
});
