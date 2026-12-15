import { json, readJson } from "@/lib/api/handler";
import { GithubProjectTracker } from "@/lib/tickets/github";

export const dynamic = "force-dynamic";

/**
 * GitHub Projects (v2) the workspace's GitHub token can see (its user's and its organizations'), or – with `url` – one project by
 * its URL (e.g. when the organization list is not accessible).
 */
export const POST = json(async (req: Request) => {
  const b = await readJson<{ url?: string }>(req);
  const gh = await GithubProjectTracker.create(null);
  if (b.url?.trim()) return { projects: [await gh.projectByUrl(b.url)], warnings: [] };
  return gh.listProjects();
});
