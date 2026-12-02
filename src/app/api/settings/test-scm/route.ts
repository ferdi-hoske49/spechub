import { json, readJson } from "@/lib/api/handler";
import { normalizeRepoPath, testRepository } from "@/lib/scm";
import { scmFromBody, type ScmRequestBody } from "@/lib/scm/request";

export const dynamic = "force-dynamic";

/** Tests the GitHub/GitLab connection; with `repository` also access and base branch (project editor). */
export const POST = json(async (req: Request) => {
  const b = await readJson<ScmRequestBody>(req);
  const scm = await scmFromBody(b);
  const repository = b.repository ? normalizeRepoPath(b.repository) : null;
  if (repository) scm.validatePath(repository);
  return { ok: true, ...(await testRepository(scm, repository, b.baseBranch)) };
});
