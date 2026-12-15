import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@/lib/errors";
import { findChange } from "@/lib/specs/service";
import { changeRepoKey, changeRepoRef, specRepos } from "@/lib/specs/repos";
import { getLocalReposDir } from "@/lib/settings";
import { checkConflicts, checkoutFeatureBranch, findLocalRepo, mergeBaseIntoBranch, openSpecApplyCommand, pushFeatureBranch, readCheckout, repoTasks } from "./repos";
import { parseTasks, setTaskDone } from "./tasks";
import type { ImplementLocalView, RepoLocalView, TasksView } from "./types";

async function publishedRepos(projectId: string, issueKey: string) {
  const change = await findChange(projectId, issueKey);
  if (!change) throw new AppError("No specs exist for this ticket yet.", 404);
  const rows = (await specRepos(change.id, { provider: change.repoProvider === "gitlab" ? "gitlab" : "github", fullName: change.repository })).filter((r) => r.branch);
  if (!rows.length) throw new AppError("Publish the specs first – the implementation works on the feature branch.", 409);
  return { change, rows };
}

/** Everything the Implement page shows: per repository the local checkout of the feature branch, commits, changed files and task progress. */
export async function getImplementLocalView(projectId: string, issueKey: string): Promise<ImplementLocalView> {
  const { change, rows } = await publishedRepos(projectId, issueKey);
  const repos = await Promise.all(
    rows.map(async (r): Promise<RepoLocalView> => {
      const ref = changeRepoRef(r);
      const found = await findLocalRepo(r.fullName);
      const local = found.dir ? await readCheckout(found.dir, r.branch!, r.baseBranch).catch(() => null) : null;
      const [tasks, applyCommand] = await Promise.all([
        repoTasks({ provider: ref.provider, fullName: r.fullName, branch: r.branch!, changeId: change.changeId, checkout: local }),
        local ? openSpecApplyCommand([local.dir, local.cloneDir]) : Promise.resolve(null),
      ]);
      return {
        key: changeRepoKey(r),
        provider: ref.provider,
        fullName: r.fullName,
        branch: r.branch!,
        baseBranch: r.baseBranch,
        branchUrl: r.branchUrl,
        mrUrl: r.mrUrl,
        mrNumber: r.mrNumber,
        local,
        localProblem: found.problem ?? (found.dir && !local ? "The local clone could not be read." : null),
        tasks,
        applyCommand,
      };
    }),
  );
  return { changeId: change.changeId, reposDir: await getLocalReposDir(), repos };
}

async function changeRepo(projectId: string, issueKey: string, repoKey: string) {
  const { change, rows } = await publishedRepos(projectId, issueKey);
  const row = rows.find((r) => changeRepoKey(r) === repoKey);
  if (!row) throw new AppError("Unknown repository.", 404);
  const found = await findLocalRepo(row.fullName);
  if (!found.dir) throw new AppError(found.problem ?? "No local clone found.", 409);
  return { dir: found.dir, provider: changeRepoRef(row).provider, fullName: row.fullName, branch: row.branch!, baseBranch: row.baseBranch, changeId: change.changeId };
}

/** Checks the feature branch of one repository out in the local clone. */
export async function checkoutChangeRepo(projectId: string, issueKey: string, repoKey: string) {
  return checkoutFeatureBranch(await changeRepo(projectId, issueKey, repoKey));
}

/** Pushes the commits Claude Code made on the feature branch (fast-forward only). */
export async function pushChangeRepo(projectId: string, issueKey: string, repoKey: string) {
  return pushFeatureBranch(await changeRepo(projectId, issueKey, repoKey));
}

/** Merges the current base branch into the local feature branch (not pushed). */
export async function mergeBaseChangeRepo(projectId: string, issueKey: string, repoKey: string) {
  return mergeBaseIntoBranch(await changeRepo(projectId, issueKey, repoKey));
}

/** Merge conflict check of the feature branch against its base branch. */
export async function checkChangeRepoConflicts(projectId: string, issueKey: string, repoKey: string) {
  return checkConflicts(await changeRepo(projectId, issueKey, repoKey));
}

/**
 * Ticks a task of tasks.md off (or on again) by hand – for checks only a human can do (e.g. a visual check).
 * Writes the working tree of the checked-out feature branch, like Claude Code does; the change is committed with the next commit.
 */
export async function setChangeTask(projectId: string, issueKey: string, input: { repoKey?: unknown; line?: unknown; text?: unknown; done?: unknown }): Promise<TasksView> {
  const line = Number(input.line);
  if (!Number.isInteger(line) || line < 0 || typeof input.text !== "string" || typeof input.done !== "boolean") throw new AppError("line, text and done are required.");
  const repo = await changeRepo(projectId, issueKey, String(input.repoKey ?? ""));
  const local = await readCheckout(repo.dir, repo.branch, repo.baseBranch);
  if (!local.checkedOut) throw new AppError(`Check out ${repo.branch} first – tasks are ticked off in its working tree.`, 409);
  const file = path.join(local.dir, "openspec", "changes", repo.changeId, "tasks.md");
  const text = await fs.readFile(file, "utf8").catch(() => null);
  if (text === null) throw new AppError(`openspec/changes/${repo.changeId}/tasks.md is not in the working tree.`, 404);
  const next = setTaskDone(text, line, input.text, input.done);
  if (next === null) throw new AppError("tasks.md changed in the meantime – reload and try again.", 409);
  if (next !== text) await fs.writeFile(file, next, "utf8");
  return parseTasks(next, "working-tree");
}
