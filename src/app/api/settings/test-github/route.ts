import { json, readJson } from "@/lib/api/handler";
import { githubFromSettings, testGithub } from "@/lib/github/client";

export const dynamic = "force-dynamic";

interface Body {
  githubApiUrl?: string;
  githubToken?: string;
  /** Optional: also check access to this repository and base branch (used by the project editor). */
  repository?: string;
  baseBranch?: string;
}

export const POST = json(async (req: Request) => {
  const b = await readJson<Body>(req);
  const { octokit } = await githubFromSettings({
    apiUrl: b.githubApiUrl?.trim() || undefined,
    token: b.githubToken?.trim() || undefined,
  });
  const res = await testGithub(octokit, b.repository?.trim() || null);
  let baseBranchExists: boolean | null = null;
  const baseBranch = b.baseBranch?.trim() || res.repo?.defaultBranch || null;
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
