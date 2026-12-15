import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { json, readJson } from "@/lib/api/handler";
import { AppError } from "@/lib/errors";
import { scanLocalRepos } from "@/lib/local/repos";
import { getLocalReposDir } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Looks for git clones in the (unsaved) folder from the form, or the saved one. */
export const POST = json(async (req: Request) => {
  const { dir } = await readJson<{ dir?: string }>(req);
  const typed = dir?.trim();
  const home = process.env.SPECHUB_HOST_HOME || os.homedir();
  const root = typed ? path.resolve(typed === "~" ? home : typed.startsWith("~/") ? path.join(home, typed.slice(2)) : typed) : await getLocalReposDir();
  if (!root) throw new AppError("Enter a folder first.");
  const exists = await fs.stat(root).then((s) => s.isDirectory(), () => false);
  if (!exists) {
    throw new AppError(`The folder ${root} is not visible to SpecHub. When SpecHub runs in Docker, mount it (SPECHUB_REPOS_DIR or SPECHUB_EXTRA_REPOS_DIR in .env, see docker-compose.yml) and use the same absolute path here.`, 404);
  }
  const repos = await scanLocalRepos(root, { force: true });
  return { root, repos: repos.map((r) => ({ dir: r.dir, remotes: r.remotes })) };
});
