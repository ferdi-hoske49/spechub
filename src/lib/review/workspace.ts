import "server-only";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ScmProvider } from "@/lib/scm";
import { git } from "@/lib/impl/git";
import { workspacesDir } from "@/lib/impl/workspace";

const execFileAsync = promisify(execFile);

/**
 * Review workspaces live below the implementation workspaces (the agent policy allows reading there):
 * data/workspaces/reviews/<reviewId>/{repo,skill}. They are removed when the review finishes.
 */
export function reviewDir(reviewId: string): string {
  return path.join(workspacesDir(), "reviews", reviewId);
}

async function extract(scm: ScmProvider, fullName: string, sha: string, into: string) {
  const data = await scm.downloadTarball(fullName, sha);
  const tarFile = path.join(os.tmpdir(), `spechub-review-${process.pid}-${Date.now()}.tar.gz`);
  await fs.writeFile(tarFile, data);
  try {
    await execFileAsync("tar", ["-xzf", tarFile, "-C", into, "--strip-components=1"], { maxBuffer: 64 * 1024 * 1024 });
  } finally {
    await fs.rm(tarFile, { force: true });
  }
}

/**
 * The code under review is untrusted: a symlink in the archive could point to files outside the workspace
 * (~/.ssh, SpecHub's data). Replace every symlink by a text file holding its target – what git itself stores
 * for a symlink – so the diff still shows changed link targets.
 */
async function neutralizeSymlinks(root: string) {
  const walk = async (dir: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.name === ".git" && dir === root) continue;
      if (e.isSymbolicLink()) {
        const target = await fs.readlink(p).catch(() => "");
        await fs.rm(p, { force: true });
        await fs.writeFile(p, target);
      } else if (e.isDirectory()) await walk(p);
    }
  };
  await walk(root);
}

async function clearWorkingTree(root: string) {
  for (const e of await fs.readdir(root)) if (e !== ".git") await fs.rm(path.join(root, e), { recursive: true, force: true });
}

async function snapshotCommit(dir: string, message: string) {
  await neutralizeSymlinks(dir);
  await git(dir, ["add", "-A", "-f", "."]); // the exact tree of the archive, also files matching .gitignore
  await git(dir, ["commit", "-q", "--no-verify", "--allow-empty", "-m", message]);
  return (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
}

export interface ReviewRepo {
  dir: string;
  /** Local commit holding the diff base (merge base). */
  baseRef: string;
  /** Local branch names. */
  targetBranch: string;
  sourceBranch: string;
  /**
   * Follow-up reviews: state of `review-previous` (the head reviewed last time).
   * "same" = nothing was pushed since · "missing" = the old head could not be downloaded (force-push + garbage collection).
   */
  previous: { state: "available" | "same" | "missing"; sha: string; error?: string } | null;
}

/**
 * Local git repository with two commits: the diff base on `targetBranch`, and the head of the pull/merge request on
 * `sourceBranch` (checked out). `git diff <baseRef>...HEAD` is exactly the change under review. No clone, no credentials.
 */
export async function prepareReviewRepo(opts: {
  scm: ScmProvider;
  fullName: string;
  baseSha: string;
  headSha: string;
  targetBranch: string;
  sourceBranch: string;
  dir: string;
  /** Follow-up review: head of the previous review, committed on its own branch on top of the base. */
  previousHeadSha?: string | null;
}): Promise<ReviewRepo> {
  const { scm, fullName, dir } = opts;
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  const safe = (b: string, fallback: string) => (/^[A-Za-z0-9._/-]+$/.test(b) && !b.includes("..") ? b : fallback);
  const target = safe(opts.targetBranch, "target");
  let source = safe(opts.sourceBranch, "review");
  if (source === target) source = `review/${source}`;

  await extract(scm, fullName, opts.baseSha, dir);
  await git(dir, ["init", "-q", "-b", target]);
  await git(dir, ["config", "core.autocrlf", "false"]);
  await git(dir, ["config", "commit.gpgsign", "false"]);
  await git(dir, ["config", "core.hooksPath", "/dev/null"]);
  const baseRef = await snapshotCommit(dir, `Base of the review: ${opts.targetBranch} @ ${opts.baseSha.slice(0, 12)} (merge base)`);

  let previous: ReviewRepo["previous"] = null;
  const prevSha = opts.previousHeadSha;
  if (prevSha && prevSha !== opts.headSha) {
    await git(dir, ["checkout", "-q", "-b", "spechub-previous-review"]);
    await clearWorkingTree(dir);
    try {
      await extract(scm, fullName, prevSha, dir);
      const prevRef = await snapshotCommit(dir, `Head reviewed last time: ${opts.sourceBranch} @ ${prevSha.slice(0, 12)}`);
      await git(dir, ["tag", "review-previous", prevRef]);
      previous = { state: "available", sha: prevSha };
    } catch (err) {
      previous = { state: "missing", sha: prevSha, error: (err as Error).message };
    }
    await clearWorkingTree(dir);
    await git(dir, ["checkout", "-q", "-f", target]);
    if (previous.state === "missing") await git(dir, ["branch", "-q", "-D", "spechub-previous-review"]).catch(() => null);
  } else if (prevSha) {
    previous = { state: "same", sha: prevSha };
  }

  await git(dir, ["checkout", "-q", "-b", source]);
  await clearWorkingTree(dir);
  await extract(scm, fullName, opts.headSha, dir);
  await snapshotCommit(dir, `Change under review: ${opts.sourceBranch} @ ${opts.headSha.slice(0, 12)}`);
  await git(dir, ["tag", "review-base", baseRef]);
  if (previous?.state === "same") await git(dir, ["tag", "review-previous", "HEAD"]);
  // Read-only working tree; .git stays writable so read-only git commands can refresh the index.
  await execFileAsync("chmod", ["-R", "a-w", dir]).catch(() => null);
  await execFileAsync("chmod", ["-R", "u+w", path.join(dir, ".git")]).catch(() => null);
  return { dir, baseRef, targetBranch: target, sourceBranch: source, previous };
}

export async function removeReviewDir(reviewId: string) {
  const dir = reviewDir(reviewId);
  await execFileAsync("chmod", ["-R", "u+w", dir]).catch(() => null);
  await fs.rm(dir, { recursive: true, force: true });
}
