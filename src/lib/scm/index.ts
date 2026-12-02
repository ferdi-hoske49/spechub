import "server-only";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AppError } from "@/lib/errors";
import { repoCacheDir } from "@/lib/paths";
import { getGithubConfig, getGitlabConfig, type GithubConfig, type GitlabConfig } from "@/lib/settings";
import { GitHubProvider } from "./github";
import { GitLabProvider } from "./gitlab";
import type { ScmProvider } from "./provider";
import type { ExistingDetection, ExistingSpecLocation, PublishResult, ScmKind } from "./types";

export type { ScmProvider } from "./provider";
export * from "./types";

const execFileAsync = promisify(execFile);

/* ------------------------------------------------------------------ */
/* Factory                                                             */
/* ------------------------------------------------------------------ */

export interface ScmOverrides {
  /** GitHub: API URL · GitLab: instance URL */
  url?: string;
  token?: string;
}

/** Provider client built from the stored settings (optionally with unsaved form values for connection tests). */
export async function scmFor(kind: ScmKind, overrides?: ScmOverrides): Promise<ScmProvider> {
  if (kind === "gitlab") {
    const cfg: GitlabConfig = await getGitlabConfig({ baseUrl: overrides?.url || undefined, token: overrides?.token || undefined });
    return new GitLabProvider(cfg);
  }
  const cfg: GithubConfig = await getGithubConfig({ apiUrl: overrides?.url || undefined, token: overrides?.token || undefined });
  return new GitHubProvider(cfg);
}

export { normalizeRepoPath } from "./normalize";

/* ------------------------------------------------------------------ */
/* Checks                                                              */
/* ------------------------------------------------------------------ */

export async function testRepository(scm: ScmProvider, fullName: string | null, baseBranch?: string | null) {
  const login = await scm.whoami();
  if (!fullName) return { login, repo: null, baseBranch: null, baseBranchExists: null };
  const repo = await scm.getRepo(fullName);
  const branch = baseBranch?.trim() || repo.defaultBranch;
  const baseBranchExists = !!(await scm.branchHead(fullName, branch));
  return { login, repo, baseBranch: branch, baseBranchExists };
}

export async function requireBranchHead(scm: ScmProvider, fullName: string, branch: string): Promise<string> {
  const sha = await scm.branchHead(fullName, branch);
  if (!sha) throw new AppError(`Base branch "${branch}" does not exist in ${fullName}.`, 404);
  return sha;
}

/* ------------------------------------------------------------------ */
/* Repository snapshot (read-only working copy for the agent)          */
/* ------------------------------------------------------------------ */

const snapshotLocks = new Map<string, Promise<string>>();

function cacheName(kind: ScmKind, fullName: string) {
  const flat = fullName.replace(/\//g, "__");
  return kind === "github" ? flat : `${kind}__${flat}`;
}

/** Downloads (once) and extracts the repository archive at `sha`. Returns the local directory. */
export async function ensureRepoSnapshot(scm: ScmProvider, fullName: string, sha: string): Promise<string> {
  const repoDir = path.join(repoCacheDir(), cacheName(scm.kind, fullName));
  const dir = path.join(repoDir, sha);
  const marker = path.join(dir, ".spechub-snapshot-complete");
  if (fsSync.existsSync(marker)) return dir;

  const key = `${scm.kind}:${fullName}@${sha}`;
  const pending = snapshotLocks.get(key);
  if (pending) return pending;

  const job = (async () => {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    const data = await scm.downloadTarball(fullName, sha);
    const tarFile = path.join(repoDir, `${sha}.tar.gz`);
    await fs.writeFile(tarFile, data);
    try {
      await execFileAsync("tar", ["-xzf", tarFile, "-C", dir, "--strip-components=1"], { maxBuffer: 64 * 1024 * 1024 });
    } finally {
      await fs.rm(tarFile, { force: true });
    }
    await fs.writeFile(marker, new Date().toISOString());
    await pruneSnapshots(repoDir, sha);
    return dir;
  })();
  snapshotLocks.set(key, job);
  try {
    return await job;
  } finally {
    snapshotLocks.delete(key);
  }
}

async function pruneSnapshots(repoDir: string, keepSha: string, keep = 3) {
  const entries = await fs.readdir(repoDir, { withFileTypes: true });
  const dirs = await Promise.all(
    entries
      .filter((e) => e.isDirectory() && e.name !== keepSha)
      .map(async (e) => ({ name: e.name, mtime: (await fs.stat(path.join(repoDir, e.name))).mtimeMs })),
  );
  dirs.sort((a, b) => b.mtime - a.mtime);
  for (const d of dirs.slice(keep - 1)) await fs.rm(path.join(repoDir, d.name), { recursive: true, force: true });
}

/* ------------------------------------------------------------------ */
/* Detection of existing specs / branches for a ticket                 */
/* ------------------------------------------------------------------ */

function keyPattern(issueKey: string) {
  const k = issueKey.toLowerCase().replace(/[^a-z0-9]/g, "[-_]?");
  // matches "dev-142-foo", "2025-01-01-dev-142-foo"; avoids dev-1420 when looking for dev-142
  return new RegExp(`(^|[-_/])${k}(?![0-9])`, "i");
}

export async function detectExisting(scm: ScmProvider, fullName: string, baseBranch: string, issueKey: string): Promise<ExistingDetection> {
  const { webUrl } = await scm.getRepo(fullName);
  const pattern = keyPattern(issueKey);

  const branchNames = new Set<string>();
  for (const prefix of [`feature/${issueKey}`, `feature/${issueKey.toLowerCase()}`]) {
    try {
      for (const name of await scm.listBranches(fullName, prefix)) if (pattern.test(name)) branchNames.add(name);
    } catch {
      /* ignore */
    }
  }
  const branches = [...branchNames].map((name) => ({ provider: scm.kind, repository: fullName, name, url: scm.treeUrl(webUrl, name) }));

  const specs: ExistingSpecLocation[] = [];
  const scan = async (branch: string, source: ExistingSpecLocation["source"]) => {
    let files: string[];
    try {
      const head = await scm.branchHead(fullName, branch);
      if (!head) return;
      files = await scm.listFiles(fullName, head, "openspec/changes");
    } catch {
      return;
    }
    const seen = new Set<string>();
    for (const f of files) {
      const m = f.match(/^openspec\/changes\/(?:(archive)\/)?([^/]+)\//);
      if (!m) continue;
      const dir = m[1] ? `openspec/changes/archive/${m[2]}` : `openspec/changes/${m[2]}`;
      if (seen.has(dir) || !pattern.test(m[2])) continue;
      seen.add(dir);
      specs.push({
        provider: scm.kind,
        repository: fullName,
        source,
        ref: branch,
        path: dir,
        changeId: m[2],
        archived: !!m[1],
        url: scm.treeUrl(webUrl, branch, dir),
      });
    }
  };
  await scan(baseBranch, "base-branch");
  for (const b of branches) await scan(b.name, "branch");
  return { specs, branches };
}

/** Reads all files below `dirPath` at `branch`. Returns paths relative to dirPath. */
export async function readRemoteDirectory(scm: ScmProvider, fullName: string, branch: string, dirPath: string) {
  const head = await requireBranchHead(scm, fullName, branch);
  const prefix = dirPath.replace(/\/+$/, "") + "/";
  const files: { path: string; content: string }[] = [];
  for (const p of await scm.listFiles(fullName, head, dirPath)) {
    const content = await scm.readFile(fullName, head, p);
    if (content !== null) files.push({ path: p.slice(prefix.length), content });
  }
  return { files, headSha: head };
}

/* ------------------------------------------------------------------ */
/* Publishing                                                          */
/* ------------------------------------------------------------------ */

/**
 * Creates `branch` from `baseBranch` with a single commit containing `files`.
 * Never overwrites an existing branch.
 */
export async function publishBranch(
  scm: ScmProvider,
  fullName: string,
  opts: { baseBranch: string; branch: string; message: string; files: { path: string; content: string }[]; ensureOpenspecConfig?: string },
): Promise<PublishResult> {
  if (await scm.branchHead(fullName, opts.branch)) {
    throw new AppError(`Branch "${opts.branch}" already exists in ${fullName}. It will not be overwritten.`, 409, "BRANCH_EXISTS");
  }
  const baseSha = await requireBranchHead(scm, fullName, opts.baseBranch);
  const files = [...opts.files];
  let addedConfig = false;
  if (opts.ensureOpenspecConfig && (await scm.readFile(fullName, baseSha, "openspec/config.yaml")) === null) {
    files.push({ path: "openspec/config.yaml", content: opts.ensureOpenspecConfig });
    addedConfig = true;
  }
  const { commitSha } = await scm.createBranchWithCommit(fullName, { branch: opts.branch, baseSha, message: opts.message, files });
  const { webUrl } = await scm.getRepo(fullName);
  return { branch: opts.branch, commitSha, baseSha, branchUrl: scm.treeUrl(webUrl, opts.branch), addedConfig };
}
