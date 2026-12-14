import "server-only";
import { currentWorkspace } from "@/lib/workspace-context";
import { errorMessage } from "@/lib/errors";
import { issueKeysIn } from "@/lib/jira/keys";
import type { ProjectView } from "@/lib/projects";
import { scmFor } from "@/lib/scm";
import { adoptExisting, type AdoptResult } from "@/lib/specs/service";

/**
 * Tickets that were started without SpecHub: a branch with the ticket key in its name (feat/KEY-1-…, fix/KEY-1, KEY-1-…) in one of
 * the project repositories. The overview adopts them once – specs on the branch + its pull/merge request become a published change,
 * which the board then places like any other. Branches without specs are only remembered (shown on the card).
 */

const BRANCHES_TTL_MS = 5 * 60_000;
const RESULT_TTL_MS = 10 * 60_000;
/** How long the overview waits for adoptions before it answers (they go on in the background). */
const WAIT_MS = 8_000;

const g = globalThis as {
  __spechubBranchIndex?: Map<string, { names: string[]; at: number }>;
  __spechubAdopt?: { results: Map<string, { result: AdoptResult | { adopted: false; reason: "error"; message: string }; at: number }>; inflight: Map<string, Promise<boolean>> };
};
const branchCache = (g.__spechubBranchIndex ??= new Map());
const adoptState = (g.__spechubAdopt ??= { results: new Map(), inflight: new Map() });

const ticketId = (projectId: string, key: string) => `${currentWorkspace()}:${projectId}:${key}`;

/** Ticket key → branches carrying it, over all repositories of the project (branch lists cached for a few minutes). */
export async function ticketBranches(project: ProjectView): Promise<Map<string, { repository: string; branch: string }[]>> {
  const out = new Map<string, { repository: string; branch: string }[]>();
  await Promise.all(
    project.repositories.map(async (r) => {
      const cacheKey = `${currentWorkspace()}:${r.provider}:${r.fullName.toLowerCase()}`;
      let hit = branchCache.get(cacheKey);
      if (!hit || Date.now() - hit.at > BRANCHES_TTL_MS) {
        try {
          hit = { names: await (await scmFor(r.provider)).listBranches(r.fullName), at: Date.now() };
          branchCache.set(cacheKey, hit);
        } catch {
          return; // not connected / no access – the board shows it elsewhere
        }
      }
      for (const name of hit.names) {
        for (const key of issueKeysIn(name)) out.set(key, [...(out.get(key) ?? []), { repository: r.fullName, branch: name }]);
      }
    }),
  );
  return out;
}

/** Last adoption attempt of a ticket that did not lead to a change (no specs on the branch, ambiguous, failed). */
export function adoptionProblem(projectId: string, key: string): string | null {
  const hit = adoptState.results.get(ticketId(projectId, key));
  return hit && !hit.result.adopted ? hit.result.message : null;
}

/** Adopts the ticket once (and again after RESULT_TTL_MS if it did not work). Resolves to true when a change was created. */
function adoptOnce(projectId: string, key: string): Promise<boolean> {
  const id = ticketId(projectId, key);
  const hit = adoptState.results.get(id);
  if (hit && Date.now() - hit.at < RESULT_TTL_MS) return Promise.resolve(false);
  const pending = adoptState.inflight.get(id);
  if (pending) return pending;
  const job = adoptExisting(projectId, key)
    .then((result) => {
      adoptState.results.set(id, { result, at: Date.now() });
      if (result.adopted) console.info(`[spechub] Adopted ${key}: ${result.branches.map((b) => `${b.repository}@${b.branch}`).join(", ")}`);
      return result.adopted;
    })
    .catch((err) => {
      adoptState.results.set(id, { result: { adopted: false, reason: "error", message: `Could not take over the branch: ${errorMessage(err)}` }, at: Date.now() });
      return false;
    })
    .finally(() => adoptState.inflight.delete(id));
  adoptState.inflight.set(id, job);
  return job;
}

/**
 * Adopts the given tickets that have a ticket branch. Waits a few seconds so the board can show the result right away; slower
 * adoptions finish in the background and show up on the next load. Resolves to true when at least one change was created.
 */
export async function adoptStartedTickets(project: ProjectView, keys: string[]): Promise<boolean> {
  if (!keys.length || !project.repositories.length) return false;
  const branches = await ticketBranches(project);
  const jobs = keys.filter((k) => branches.has(k)).map((k) => adoptOnce(project.id, k));
  if (!jobs.length) return false;
  const timeout = new Promise<boolean[]>((resolve) => setTimeout(() => resolve([]), WAIT_MS));
  const done = await Promise.race([Promise.all(jobs), timeout]);
  return done.some(Boolean);
}
