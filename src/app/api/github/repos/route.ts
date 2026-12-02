import { json, readJson } from "@/lib/api/handler";
import { githubFromSettings, listRepositories } from "@/lib/github/client";

export const dynamic = "force-dynamic";

export const POST = json(async (req: Request) => {
  const b = await readJson<{ githubApiUrl?: string; githubToken?: string }>(req);
  const { octokit } = await githubFromSettings({
    apiUrl: b.githubApiUrl?.trim() || undefined,
    token: b.githubToken?.trim() || undefined,
  });
  return { repos: await listRepositories(octokit) };
});
