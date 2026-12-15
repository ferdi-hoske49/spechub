import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { AppError } from "@/lib/errors";
import { getGithubConfig, getGitlabConfig, getLocalReposDir } from "@/lib/settings";
import { scmFor } from "@/lib/scm";
import { currentWorkspace } from "@/lib/workspace-context";
import type { ScmKind } from "@/lib/scm/types";
import { parseTasks } from "./tasks";
import type { ConflictCheck, LocalCheckout, LocalCommit, LocalFile, TasksView } from "./types";

/* ------------------------------------------------------------------ */
/* git                                                                 */
/* ------------------------------------------------------------------ */

interface GitOut {
  code: number;
  stdout: string;
  stderr: string;
}

/** git in the user's own clone. No prompts; `safe.directory=*` because the clone belongs to the host user, not to the container user. */
function run(cwd: string, args: string[], opts: { allowFail?: boolean; env?: Record<string, string> } = {}): Promise<GitOut> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: 120_000,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ...opts.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? Number((err as { code: number }).code) : 1) : 0;
        const res = { code, stdout: String(stdout), stderr: String(stderr) };
        if (code !== 0 && !opts.allowFail) reject(new AppError(`git ${args.find((a) => !a.startsWith("-") && !a.includes("=")) ?? ""} failed: ${redact(res.stderr || res.stdout).trim().slice(0, 600)}`, 502));
        else resolve(res);
      },
    );
  });
}

const redact = (text: string) => text.replace(/Authorization:[^\n"']*/gi, "Authorization: ***");
const ok = async (cwd: string, args: string[]) => (await run(cwd, args, { allowFail: true })).code === 0;

/** The clone's own git hooks (husky, …) are meant for the host's toolchain, not for SpecHub's environment. */
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];

const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;
function safeBranch(branch: string): string {
  if (!SAFE_BRANCH.test(branch) || branch.startsWith("-") || branch.includes("..")) throw new AppError(`Unsupported branch name “${branch}”.`);
  return branch;
}

/* ------------------------------------------------------------------ */
/* Finding the clone                                                   */
/* ------------------------------------------------------------------ */

export interface LocalRepo {
  dir: string;
  /** Normalised remote paths, e.g. "owner/repo". */
  remotes: string[];
  /** A linked worktree (.git is a file pointing to the main clone). */
  linked?: boolean;
}

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "target", "vendor", ".git"]);
const SCAN_TTL_MS = 60_000;
const scanCache = ((globalThis as { __spechubLocalScan?: Map<string, { at: number; repos: LocalRepo[] }> }).__spechubLocalScan ??= new Map());

/** "git@github.com:Owner/Repo.git" · "https://host/Owner/Repo" · "ssh://git@host:22/group/sub/repo.git" → "owner/repo" (lower case). */
export function remotePath(url: string): string | null {
  const m = url.trim().match(/^[\w.-]+@[^:/]+:(.+)$/) ?? url.trim().match(/^[a-z+]+:\/\/(?:[^@/]+@)?[^/]+\/(.+)$/i);
  if (!m) return null;
  return m[1].replace(/\/+$/, "").replace(/\.git$/, "").toLowerCase();
}

async function readRemotes(dir: string): Promise<string[]> {
  const out = await run(dir, ["config", "--get-regexp", "^remote\\..*\\.url$"], { allowFail: true });
  return out.stdout
    .split("\n")
    .map((l) => remotePath(l.replace(/^\S+\s+/, "")))
    .filter((p): p is string => !!p);
}

/** Git repositories below `root` (up to three levels deep: root/group/subgroup/repo). */
export async function scanLocalRepos(root: string, opts: { force?: boolean } = {}): Promise<LocalRepo[]> {
  const hit = scanCache.get(root);
  if (!opts.force && hit && Date.now() - hit.at < SCAN_TTL_MS) return hit.repos;
  const repos: LocalRepo[] = [];
  const walk = async (dir: string, depth: number) => {
    const gitStat = await fs.stat(path.join(dir, ".git")).catch(() => null);
    if (gitStat) {
      repos.push({ dir, remotes: await readRemotes(dir), linked: !gitStat.isDirectory() });
      return;
    }
    if (depth >= 3) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) await walk(path.join(dir, e.name), depth + 1);
    }
  };
  await walk(root, 0);
  scanCache.set(root, { at: Date.now(), repos });
  return repos;
}

export async function findLocalRepo(fullName: string): Promise<{ dir: string; problem: null } | { dir: null; problem: string }> {
  const root = await getLocalReposDir();
  if (!root) return { dir: null, problem: "No local folder is configured for this workspace (Settings → Local repositories)." };
  const exists = await fs.stat(root).then((s) => s.isDirectory(), () => false);
  if (!exists) {
    return { dir: null, problem: `The folder ${root} is not visible to SpecHub. When SpecHub runs in Docker, the folder has to be mounted (SPECHUB_REPOS_DIR or SPECHUB_EXTRA_REPOS_DIR in .env, see docker-compose.yml).` };
  }
  const wanted = fullName.toLowerCase();
  const matches = (await scanLocalRepos(root)).filter((r) => r.remotes.includes(wanted));
  const repo = matches.find((r) => !r.linked) ?? matches[0]; // the clone itself before worktrees that happen to live below the folder
  return repo ? { dir: repo.dir, problem: null } : { dir: null, problem: `No local clone of ${fullName} found below ${root}.` };
}

/* ------------------------------------------------------------------ */
/* State of the feature branch                                         */
/* ------------------------------------------------------------------ */

const parseNumstat = (text: string) =>
  new Map(
    text
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [a, d, ...rest] = l.split("\t");
        return [rest.join("\t"), { additions: Number(a) || 0, deletions: Number(d) || 0 }] as const;
      }),
  );

interface Worktree {
  path: string;
  /** Branch name without refs/heads/, null when detached. */
  branch: string | null;
}

async function listWorktrees(dir: string): Promise<Worktree[]> {
  const out = (await run(dir, ["worktree", "list", "--porcelain"], { allowFail: true })).stdout;
  const list: Worktree[] = [];
  for (const block of out.split(/\n\n+/)) {
    const p = block.match(/^worktree (.+)$/m)?.[1];
    if (!p) continue;
    list.push({ path: p, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null });
  }
  return list;
}

/**
 * The working tree in which the branch is checked out: the clone itself or one of its worktrees (Claude Code and
 * people working on several branches at once use `git worktree`). Falls back to the clone.
 */
export async function resolveWorktree(cloneDir: string, branch: string): Promise<{ dir: string; worktree: boolean }> {
  const list = await listWorktrees(cloneDir);
  const main = path.resolve(list[0]?.path ?? cloneDir); // git lists the main working tree first
  const hit = list.find((w) => w.branch === branch);
  if (!hit) return { dir: cloneDir, worktree: path.resolve(cloneDir) !== main };
  if (path.resolve(hit.path) === main) return { dir: hit.path, worktree: false };
  const visible = await fs.stat(hit.path).then((s) => s.isDirectory(), () => false);
  return visible ? { dir: hit.path, worktree: true } : { dir: cloneDir, worktree: false };
}

export async function readCheckout(cloneDir: string, branch: string, baseBranch: string): Promise<LocalCheckout> {
  safeBranch(branch);
  const { dir, worktree } = await resolveWorktree(cloneDir, branch);
  const cur = (await run(dir, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true })).stdout.trim();
  const currentBranch = cur && cur !== "HEAD" ? cur : null;
  const porcelain = (await run(dir, ["status", "--porcelain"], { allowFail: true })).stdout.split("\n").filter(Boolean);
  const [branchLocal, branchFetched, baseFetched, baseLocal] = await Promise.all([
    ok(dir, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]),
    ok(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`]),
    ok(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${baseBranch}`]),
    ok(dir, ["show-ref", "--verify", "--quiet", `refs/heads/${baseBranch}`]),
  ]);
  const checkedOut = currentBranch === branch;
  const baseRef = baseFetched ? `origin/${baseBranch}` : baseLocal ? baseBranch : null;
  const ref = branchLocal ? branch : branchFetched ? `origin/${branch}` : null;

  let ahead = 0;
  let behind = 0;
  if (branchLocal && branchFetched) {
    const [a, b] = (await run(dir, ["rev-list", "--left-right", "--count", `${branch}...origin/${branch}`], { allowFail: true })).stdout.trim().split(/\s+/);
    ahead = Number(a) || 0;
    behind = Number(b) || 0;
  }

  const commits: LocalCommit[] = [];
  const files: LocalFile[] = [];
  if (ref && baseRef) {
    const unpushed = new Set(
      branchFetched && branchLocal ? (await run(dir, ["rev-list", `origin/${branch}..${branch}`], { allowFail: true })).stdout.split("\n").filter(Boolean) : [],
    );
    const log = await run(dir, ["log", "-n", "50", "--format=%H%x1f%s%x1f%an%x1f%aI", `${baseRef}..${ref}`], { allowFail: true });
    for (const line of log.stdout.split("\n").filter(Boolean)) {
      const [sha, subject, author, date] = line.split("\x1f");
      commits.push({ sha, subject, author, date, unpushed: branchFetched ? unpushed.has(sha) : branchLocal });
    }

    const mb = (await run(dir, ["merge-base", baseRef, ref], { allowFail: true })).stdout.trim();
    if (mb) {
      // Checked out: compare with the working tree, so uncommitted work shows up while Claude Code is still busy.
      const range = checkedOut ? [mb] : [mb, ref];
      const num = parseNumstat((await run(dir, ["diff", "--numstat", "--no-renames", ...range], { allowFail: true })).stdout);
      const status = (await run(dir, ["diff", "--name-status", "--no-renames", ...range], { allowFail: true })).stdout;
      const dirtyPaths = new Set(porcelain.map((l) => l.slice(3)));
      for (const line of status.split("\n").filter(Boolean)) {
        const [code, ...rest] = line.split("\t");
        const file = rest.join("\t");
        files.push({
          path: file,
          status: code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified",
          additions: num.get(file)?.additions ?? 0,
          deletions: num.get(file)?.deletions ?? 0,
          uncommitted: checkedOut && dirtyPaths.has(file),
        });
      }
      if (checkedOut) {
        for (const l of porcelain.filter((x) => x.startsWith("??"))) {
          const p = l.slice(3).replace(/\/$/, "");
          if (!files.some((f) => f.path === p)) files.push({ path: p, status: "added", additions: 0, deletions: 0, uncommitted: true });
        }
      }
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));

  const headSha = ref ? (await run(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true })).stdout.trim() || null : null;
  const uncommitted = checkedOut ? porcelain.length : 0;

  return {
    dir,
    cloneDir,
    worktree,
    currentBranch,
    checkedOut,
    branchLocal,
    branchFetched,
    // Untracked files don't block a switch (git keeps them, and refuses by itself if one would be overwritten) – and the
    // container doesn't know the host's global gitignore, so e.g. .claude/ folders would show up as untracked here.
    dirty: porcelain.some((l) => !l.startsWith("??")),
    uncommitted,
    ahead,
    behind,
    headSha,
    commits,
    files,
  };
}

/* ------------------------------------------------------------------ */
/* Checking the branch out                                             */
/* ------------------------------------------------------------------ */

async function remoteAuth(provider: ScmKind, fullName: string): Promise<{ url: string; header: string }> {
  const basic = (user: string, token: string) => `Authorization: Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`;
  if (provider === "gitlab") {
    const cfg = await getGitlabConfig();
    return { url: `${cfg.baseUrl}/${fullName}.git`, header: basic("oauth2", cfg.token) };
  }
  const cfg = await getGithubConfig();
  const web = /\/\/api\.github\.com/.test(cfg.apiUrl) ? "https://github.com" : cfg.apiUrl.replace(/\/api\/v3\/?$/, "");
  return { url: `${web}/${fullName}.git`, header: basic("x-access-token", cfg.token) };
}

const FETCH_TTL_MS = 30_000;
const fetchCache = ((globalThis as { __spechubLocalFetch?: Map<string, number> }).__spechubLocalFetch ??= new Map());

/**
 * Updates refs/remotes/origin/<branch> for the given branches with the configured token (the clone's own remote
 * credentials / SSH agent are not needed). Branches missing on the remote are skipped. Throttled per clone and branch set.
 */
async function fetchBranches(dir: string, provider: ScmKind, fullName: string, branches: string[], opts: { force?: boolean } = {}): Promise<GitOut> {
  const names = [...new Set(branches.map(safeBranch))];
  const key = `${path.resolve(dir)}|${names.join(",")}`;
  if (!opts.force && Date.now() - (fetchCache.get(key) ?? 0) < FETCH_TTL_MS) return { code: 0, stdout: "", stderr: "" };
  const auth = await remoteAuth(provider, fullName);
  const extra = ["-c", `http.extraHeader=${auth.header}`];
  // Fetching a refspec whose branch does not exist fails the whole fetch – ask the remote which ones exist first.
  const lsRemote = await run(dir, [...extra, "ls-remote", "--heads", auth.url, ...names.map((b) => `refs/heads/${b}`)], { allowFail: true });
  if (lsRemote.code !== 0) return lsRemote;
  const existing = names.filter((b) => lsRemote.stdout.split("\n").some((l) => l.endsWith(`\trefs/heads/${b}`)));
  for (const b of names.filter((n) => !existing.includes(n))) {
    // Gone on the remote: drop the stale tracking ref so nothing is pushed or compared against an outdated state.
    await run(dir, ["update-ref", "-d", `refs/remotes/origin/${b}`], { allowFail: true });
  }
  if (!existing.length) {
    fetchCache.set(key, Date.now());
    return { code: 0, stdout: "", stderr: "" };
  }
  const res = await run(dir, [...extra, "fetch", "--no-tags", auth.url, ...existing.map((b) => `+refs/heads/${b}:refs/remotes/origin/${b}`)], { allowFail: true });
  if (res.code === 0) fetchCache.set(key, Date.now());
  return res;
}

/**
 * Fetches the feature branch (with the configured token – the clone's own remote credentials / SSH agent are not needed)
 * and switches to it. Never touches uncommitted work: a dirty clone on another branch is refused.
 */
export async function checkoutFeatureBranch(opts: { dir: string; provider: ScmKind; fullName: string; branch: string; baseBranch: string }): Promise<{ action: "already" | "switched" | "created" }> {
  const { dir, provider, fullName } = opts;
  const branch = safeBranch(opts.branch);
  const baseBranch = safeBranch(opts.baseBranch);
  const before = await readCheckout(dir, branch, baseBranch);
  if (before.checkedOut) return { action: "already" };
  if (before.dirty) throw new AppError(`${path.basename(dir)} has uncommitted changes on “${before.currentBranch ?? "a detached HEAD"}” – commit or stash them first.`, 409);

  const fetched = await fetchBranches(dir, provider, fullName, [branch, baseBranch], { force: true });
  const fetchedBranch = await ok(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);
  if (fetched.code !== 0 && !before.branchLocal) throw new AppError(`Could not fetch ${branch}: ${redact(fetched.stderr).trim().slice(0, 500)}`, 502);

  if (before.branchLocal) {
    await run(dir, [...NO_HOOKS, "switch", branch]);
    if (fetchedBranch) await run(dir, [...NO_HOOKS, "merge", "--ff-only", `origin/${branch}`], { allowFail: true }); // catches up when behind, leaves diverged work alone
    return { action: "switched" };
  }
  if (!fetchedBranch) throw new AppError(`The branch ${branch} does not exist on the remote.`, 404);
  await run(dir, [...NO_HOOKS, "switch", "-c", branch, "--track", `origin/${branch}`]);
  return { action: "created" };
}

/* ------------------------------------------------------------------ */
/* Pushing what Claude Code committed                                  */
/* ------------------------------------------------------------------ */

const count = async (dir: string, range: string) => Number((await run(dir, ["rev-list", "--count", range], { allowFail: true })).stdout.trim()) || 0;

/**
 * Pushes the local feature branch to the remote with the configured token – fast-forward only, never forced, never a
 * new branch (the branch has to exist on the remote already, so a fork's branch can't end up in the wrong repository).
 * Uncommitted changes are not part of the push. The clone's git hooks are skipped (they are meant for the host's toolchain).
 */
export async function pushFeatureBranch(opts: { dir: string; provider: ScmKind; fullName: string; branch: string }): Promise<{ pushed: number; headSha: string }> {
  const { dir, provider, fullName } = opts;
  const branch = safeBranch(opts.branch);
  if (!(await ok(dir, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]))) throw new AppError(`There is no local branch ${branch} in ${path.basename(dir)}.`, 409);

  const fetched = await fetchBranches(dir, provider, fullName, [branch], { force: true });
  if (fetched.code !== 0) throw new AppError(`Could not reach the remote: ${redact(fetched.stderr).trim().slice(0, 500)}`, 502);
  if (!(await ok(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`]))) {
    throw new AppError(`The branch ${branch} does not exist in ${fullName} – SpecHub only pushes to existing branches.`, 409);
  }
  const ahead = await count(dir, `origin/${branch}..${branch}`);
  const behind = await count(dir, `${branch}..origin/${branch}`);
  if (behind > 0) {
    throw new AppError(
      `The remote branch has ${behind} commit${behind === 1 ? "" : "s"} your local branch does not have. Pull them first (git pull --rebase) – SpecHub never force-pushes.`,
      409,
      "BRANCH_DIVERGED",
    );
  }
  const headSha = (await run(dir, ["rev-parse", `refs/heads/${branch}`])).stdout.trim();
  if (ahead === 0) return { pushed: 0, headSha };

  const auth = await remoteAuth(provider, fullName);
  const res = await run(dir, [...NO_HOOKS, "-c", `http.extraHeader=${auth.header}`, "push", "--no-verify", "--porcelain", auth.url, `${headSha}:refs/heads/${branch}`], { allowFail: true });
  if (res.code !== 0) throw new AppError(`Push rejected: ${redact(res.stderr || res.stdout).trim().slice(0, 600)}`, 502);
  // Pushing to a URL does not move the tracking ref – do it ourselves so "ahead" is right immediately.
  await run(dir, ["update-ref", `refs/remotes/origin/${branch}`, headSha], { allowFail: true });
  await run(dir, ["branch", `--set-upstream-to=origin/${branch}`, branch], { allowFail: true });
  return { pushed: ahead, headSha };
}

/* ------------------------------------------------------------------ */
/* Merging the base branch in                                          */
/* ------------------------------------------------------------------ */

/**
 * Who the merge commit is by: the identity git itself knows for the clone (its own config), else the owner of the
 * configured token – inside the container the host's global git config (and its per-folder includes) is not available.
 */
async function commitIdentityEnv(dir: string, provider: ScmKind): Promise<Record<string, string>> {
  if (await ok(dir, ["var", "GIT_COMMITTER_IDENT"])) return {};
  const id = await (await scmFor(provider)).commitIdentity();
  return { GIT_AUTHOR_NAME: id.name, GIT_AUTHOR_EMAIL: id.email, GIT_COMMITTER_NAME: id.name, GIT_COMMITTER_EMAIL: id.email };
}

export interface MergeBaseResult {
  /** "merged" = merge commit · "fast-forward" = the branch had no own commits · "up-to-date" = nothing to merge. */
  action: "merged" | "fast-forward" | "up-to-date";
  /** Commits of the base branch that came in. */
  commits: number;
  headSha: string;
}

/**
 * Brings the local feature branch up to date with its base branch: fetches both and merges origin/<base> into the
 * branch (a merge, never a rebase – the branch is pushed already). Nothing is pushed; the push button does that.
 * Checked out (clone or worktree): `git merge` in that working tree, refused with uncommitted changes to tracked files,
 * aborted again on conflicts. Not checked out: the merge commit is built in memory and the branch ref moved, so the
 * working tree of the clone is not touched. A local branch behind its remote is fast-forwarded first; a diverged one is refused.
 */
export async function mergeBaseIntoBranch(opts: { dir: string; provider: ScmKind; fullName: string; branch: string; baseBranch: string }): Promise<MergeBaseResult> {
  const { provider, fullName } = opts;
  const branch = safeBranch(opts.branch);
  const baseBranch = safeBranch(opts.baseBranch);
  if (branch === baseBranch) throw new AppError(`${branch} is the base branch itself.`);
  const { dir } = await resolveWorktree(opts.dir, branch);
  if (!(await ok(dir, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]))) {
    throw new AppError(`There is no local branch ${branch} in ${path.basename(dir)} – check it out first.`, 409);
  }
  const fetched = await fetchBranches(dir, provider, fullName, [branch, baseBranch], { force: true });
  if (fetched.code !== 0) throw new AppError(`Could not reach the remote: ${redact(fetched.stderr).trim().slice(0, 500)}`, 502);
  if (!(await ok(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${baseBranch}`]))) {
    throw new AppError(`The base branch ${baseBranch} does not exist on the remote.`, 404);
  }

  const cur = (await run(dir, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true })).stdout.trim();
  const checkedOut = cur === branch;
  if (checkedOut) {
    const dirty = (await run(dir, ["status", "--porcelain", "--untracked-files=no"])).stdout.trim();
    if (dirty) throw new AppError(`${branch} has uncommitted changes in ${dir} – commit or stash them first (Claude Code may still be at it).`, 409);
  }
  const head = async () => (await run(dir, ["rev-parse", `refs/heads/${branch}`])).stdout.trim();
  const base = `refs/remotes/origin/${baseBranch}`;

  // Commits someone else pushed to the feature branch come first, else the push after the merge would be refused.
  if (await ok(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`])) {
    const behind = await count(dir, `${branch}..origin/${branch}`);
    if (behind > 0) {
      if ((await count(dir, `origin/${branch}..${branch}`)) > 0) {
        throw new AppError(
          `The remote ${branch} has ${behind} commit${behind === 1 ? "" : "s"} your local branch lacks, and you have local commits too – merge origin/${branch} first (see the prompt for Claude Code).`,
          409,
          "BRANCH_DIVERGED",
        );
      }
      if (checkedOut) await run(dir, [...NO_HOOKS, "merge", "--ff-only", `refs/remotes/origin/${branch}`]);
      else await run(dir, ["update-ref", `refs/heads/${branch}`, `refs/remotes/origin/${branch}`, await head()]);
    }
  }

  const before = await head();
  const commits = await count(dir, `${before}..${base}`);
  if (commits === 0) return { action: "up-to-date", commits: 0, headSha: before };
  const message = `Merge branch '${baseBranch}' into ${branch}`;
  const env = await commitIdentityEnv(dir, provider);
  const fastForward = (await count(dir, `${base}..${before}`)) === 0;

  if (checkedOut) {
    const res = await run(dir, [...NO_HOOKS, "merge", "--no-edit", "--no-verify", "-m", message, base], { allowFail: true, env });
    if (res.code !== 0) {
      const files = (await run(dir, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true })).stdout.split("\n").filter(Boolean);
      await run(dir, ["merge", "--abort"], { allowFail: true });
      if (files.length) throw new AppError(`Merging ${baseBranch} conflicts in ${files.join(", ")} – nothing was changed. Let Claude Code resolve it (Copy prompt).`, 409, "MERGE_CONFLICT");
      throw new AppError(`git merge failed: ${redact(res.stderr || res.stdout).trim().slice(0, 600)}`, 502);
    }
  } else if (fastForward) {
    await run(dir, ["update-ref", `refs/heads/${branch}`, base, before]);
  } else {
    const conflicts = await mergeConflicts(dir, before, base);
    if (conflicts) throw new AppError(`Merging ${baseBranch} conflicts in ${conflicts.join(", ")} – nothing was changed. Let Claude Code resolve it (Copy prompt).`, 409, "MERGE_CONFLICT");
    const tree = (await run(dir, ["merge-tree", "--write-tree", before, base])).stdout.split("\n")[0].trim();
    const commit = (await run(dir, ["commit-tree", tree, "-p", before, "-p", base, "-m", message], { env })).stdout.trim();
    await run(dir, ["update-ref", "-m", message, `refs/heads/${branch}`, commit, before]); // fails if the branch moved meanwhile
  }
  const headSha = await head();
  return { action: fastForward ? "fast-forward" : "merged", commits, headSha };
}

/* ------------------------------------------------------------------ */
/* Merge conflict check                                                */
/* ------------------------------------------------------------------ */

/** Files `git merge-tree` reports as conflicted (exit 1) – null when the merge is clean (exit 0). */
async function mergeConflicts(dir: string, ours: string, theirs: string): Promise<string[] | null> {
  const res = await run(dir, ["merge-tree", "--write-tree", "--name-only", "--no-messages", ours, theirs], { allowFail: true });
  if (res.code === 0) return null;
  if (res.code !== 1) throw new AppError(`The merge check failed: ${redact(res.stderr).trim().slice(0, 400)}`, 502);
  // First line: tree id of the (conflicted) result, then one conflicted path per line.
  return [...new Set(res.stdout.split("\n").slice(1).map((l) => l.trim()).filter(Boolean))];
}

/**
 * Would the branch merge cleanly? Fetches base and feature branch, then merges in memory (`git merge-tree`, nothing in
 * the working tree is touched). Checks the local branch – including commits that are not pushed yet – against the
 * current base branch, and, when the remote feature branch has commits the local one lacks, against those too.
 */
export async function checkConflicts(opts: { dir: string; provider: ScmKind; fullName: string; branch: string; baseBranch: string }): Promise<ConflictCheck> {
  const { dir, provider, fullName } = opts;
  const branch = safeBranch(opts.branch);
  const baseBranch = safeBranch(opts.baseBranch);
  const fetched = await fetchBranches(dir, provider, fullName, [branch, baseBranch]);
  const fetchError = fetched.code !== 0 ? redact(fetched.stderr).trim().slice(0, 300) : null;

  const [branchLocal, branchFetched, baseFetched] = await Promise.all([
    ok(dir, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]),
    ok(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`]),
    ok(dir, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${baseBranch}`]),
  ]);
  const ref = branchLocal ? branch : branchFetched ? `origin/${branch}` : null;
  if (!ref) throw new AppError(`The branch ${branch} is neither local nor on the remote.`, 404);
  if (!baseFetched) throw new AppError(fetchError ? `Could not fetch ${baseBranch}: ${fetchError}` : `The base branch ${baseBranch} does not exist on the remote.`, 502);

  const sha = async (r: string) => (await run(dir, ["rev-parse", `${r}^{commit}`])).stdout.trim();
  const [headSha, baseSha] = await Promise.all([sha(ref), sha(`origin/${baseBranch}`)]);
  const behindBase = await count(dir, `${ref}..origin/${baseBranch}`);
  const baseFiles = behindBase > 0 ? await mergeConflicts(dir, ref, `origin/${baseBranch}`) : null;

  let remote: ConflictCheck["remote"] = null;
  if (branchLocal && branchFetched) {
    const behind = await count(dir, `${branch}..origin/${branch}`);
    if (behind > 0) remote = { behind, files: (await mergeConflicts(dir, branch, `origin/${branch}`)) ?? [] };
  }

  return {
    checkedAt: new Date().toISOString(),
    branch,
    baseBranch,
    headSha,
    baseSha,
    behindBase,
    conflicts: baseFiles ?? [],
    remote,
    fetchError,
  };
}

/* ------------------------------------------------------------------ */
/* tasks.md                                                            */
/* ------------------------------------------------------------------ */

const REMOTE_TASKS_TTL_MS = 45_000;
const remoteTaskCache = ((globalThis as { __spechubRemoteTasks?: Map<string, { at: number; value: TasksView | null }> }).__spechubRemoteTasks ??= new Map());

async function remoteTasks(provider: ScmKind, fullName: string, branch: string, changeId: string): Promise<TasksView | null> {
  const key = `${currentWorkspace()}:${provider}:${fullName.toLowerCase()}:${branch}:${changeId}`;
  const hit = remoteTaskCache.get(key);
  if (hit && Date.now() - hit.at < REMOTE_TASKS_TTL_MS) return hit.value;
  const scm = await scmFor(provider);
  const sha = await scm.branchHead(fullName, branch);
  const text = sha ? await scm.readFile(fullName, sha, `openspec/changes/${changeId}/tasks.md`) : null;
  const value = text ? parseTasks(text, "remote") : null;
  remoteTaskCache.set(key, { at: Date.now(), value });
  return value;
}

/** Task progress of a change in one repository: live from the working tree while the branch is checked out, else from the remote branch. */
export async function repoTasks(opts: {
  provider: ScmKind;
  fullName: string;
  branch: string;
  changeId: string;
  checkout?: Pick<LocalCheckout, "dir" | "checkedOut" | "branchLocal" | "branchFetched"> | null;
}): Promise<TasksView | null> {
  const file = `openspec/changes/${opts.changeId}/tasks.md`;
  const co = opts.checkout;
  if (co?.checkedOut) {
    const text = await fs.readFile(path.join(co.dir, file), "utf8").catch(() => null);
    if (text) return parseTasks(text, "working-tree");
  }
  const remote = await remoteTasks(opts.provider, opts.fullName, opts.branch, opts.changeId).catch(() => null);
  if (remote) return remote;
  if (co && (co.branchLocal || co.branchFetched)) {
    const text = (await run(co.dir, ["show", `${co.branchLocal ? opts.branch : `origin/${opts.branch}`}:${file}`], { allowFail: true })).stdout;
    if (text) return parseTasks(text, "local-branch");
  }
  return null;
}

/** Task progress for the overview: cheap check whether the branch is checked out locally (live progress), else the pushed branch. */
export async function overviewTasks(opts: { provider: ScmKind; fullName: string; branch: string; changeId: string }): Promise<TasksView | null> {
  const found = await findLocalRepo(opts.fullName).catch(() => null);
  let checkout: { dir: string; checkedOut: boolean; branchLocal: boolean; branchFetched: boolean } | null = null;
  if (found?.dir) {
    const cur = (await run(found.dir, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true })).stdout.trim();
    checkout = { dir: found.dir, checkedOut: cur === opts.branch, branchLocal: false, branchFetched: false };
  }
  return repoTasks({ ...opts, checkout });
}

/* ------------------------------------------------------------------ */
/* OpenSpec's apply command for Claude Code                            */
/* ------------------------------------------------------------------ */

/** Where `openspec init/update --tools claude` puts the apply workflow, and the slash command that runs it (newest first). */
const APPLY_COMMANDS: { file: string; command: string }[] = [
  { file: ".claude/commands/opsx/apply.md", command: "/opsx:apply" },
  { file: ".claude/skills/openspec-apply-change/SKILL.md", command: "/openspec-apply-change" },
  { file: ".claude/commands/openspec/apply.md", command: "/openspec:apply" }, // OpenSpec < 1.0
];

/** The slash command that applies an OpenSpec change in Claude Code, if the repository has OpenSpec's Claude integration (null otherwise). */
export async function openSpecApplyCommand(dirs: string[]): Promise<string | null> {
  for (const { file, command } of APPLY_COMMANDS) {
    for (const dir of new Set(dirs)) {
      if (await fs.stat(path.join(dir, file)).then((s) => s.isFile(), () => false)) return command;
    }
  }
  return null;
}
