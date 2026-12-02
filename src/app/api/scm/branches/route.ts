import { json, readJson } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { normalizeRepoPath } from "@/lib/scm";
import { scmFromBody, type ScmRequestBody } from "@/lib/scm/request";

export const dynamic = "force-dynamic";

export const POST = json(async (req: Request) => {
  const b = await readJson<ScmRequestBody>(req);
  const repository = normalizeRepoPath(b.repository ?? "");
  if (!repository) throw new AppError("No repository given.");
  const scm = await scmFromBody(b);
  return { branches: await scm.listBranches(repository) };
});
