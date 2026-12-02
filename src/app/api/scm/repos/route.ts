import { json, readJson } from "@/lib/api/handler";
import { scmFromBody, type ScmRequestBody } from "@/lib/scm/request";

export const dynamic = "force-dynamic";

/** Repositories (GitHub) / projects with at least Developer access (GitLab) the token can use. */
export const POST = json(async (req: Request) => {
  const scm = await scmFromBody(await readJson<ScmRequestBody>(req));
  return { repos: await scm.listRepositories() };
});
