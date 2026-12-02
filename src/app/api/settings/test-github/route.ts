import { json, readJson } from "@/lib/api/handler";
import { githubFromSettings, testGithub } from "@/lib/github/client";

export const dynamic = "force-dynamic";

interface Body {
  githubApiUrl?: string;
  githubToken?: string;
  githubRepository?: string;
  githubBaseBranch?: string;
}

export const POST = json(async (req: Request) => {
  const b = await readJson<Body>(req);
  const { octokit, cfg } = await githubFromSettings({
    apiUrl: b.githubApiUrl?.trim() || undefined,
    token: b.githubToken?.trim() || undefined,
    repository: b.githubRepository?.trim() || undefined,
  });
  const res = await testGithub(octokit, cfg.repository);
  let baseBranchExists: boolean | null = null;
  const baseBranch = b.githubBaseBranch?.trim() || cfg.baseBranch;
  if (res.repo && baseBranch) {
    const [owner, repo] = res.repo.fullName.split("/");
    try {
      await octokit.rest.git.getRef({ owner, repo, ref: `heads/${baseBranch}` });
      baseBranchExists = true;
    } catch {
      baseBranchExists = false;
    }
  }
  return { ok: true, login: res.login, repo: res.repo, baseBranch, baseBranchExists };
});
