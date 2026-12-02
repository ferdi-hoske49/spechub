import "server-only";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Octokit } from "@octokit/rest";
import { AppError } from "@/lib/errors";
import { repoCacheDir } from "@/lib/paths";
import { getGithubConfig, type GithubConfig } from "@/lib/settings";

const execFileAsync = promisify(execFile);

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface RepoRef {
  owner: string;
  repo: string;
  full: string;
}

export function octokitFor(cfg: GithubConfig): Octokit {
  return new Octokit({ auth: cfg.token, baseUrl: cfg.apiUrl, userAgent: "spechub-poc" });
}

export async function githubFromSettings(overrides?: Partial<GithubConfig>) {
  const cfg = await getGithubConfig(overrides);
  return { cfg, octokit: octokitFor(cfg) };
}

export function wrapGithubError(err: unknown, what: string): never {
  const e = err as { status?: number; message?: string };
  if (e?.status === 401) throw new AppError(`GitHub authentication failed while ${what} (401).`, 401);
  if (e?.status === 403) throw new AppError(`GitHub access denied while ${what} (403): ${e.message ?? ""}`, 403);
  if (e?.status === 404) throw new AppError(`GitHub resource not found while ${what} (404). Check repository name and token scopes.`, 404);
  throw new AppError(`GitHub error while ${what}: ${e?.message ?? String(err)}`, 502);
}

export async function testGithub(octokit: Octokit, repository: string | null) {
  let login: string;
  try {
    login = (await octokit.rest.users.getAuthenticated()).data.login;
  } catch (err) {
    wrapGithubError(err, "authenticating");
  }
  let repo: null | { fullName: string; defaultBranch: string; canPush: boolean; private: boolean } = null;
  if (repository) {
    const [owner, name] = repository.split("/");
    try {
      const r = (await octokit.rest.repos.get({ owner, repo: name })).data;
      repo = {
        fullName: r.full_name,
        defaultBranch: r.default_branch,
        canPush: !!r.permissions?.push,
        private: r.private,
      };
    } catch (err) {
      wrapGithubError(err, `reading repository ${repository}`);
    }
  }
  return { login, repo };
}

export async function listRepositories(octokit: Octokit) {
  try {
    const repos = await octokit.paginate(octokit.rest.repos.listForAuthenticatedUser, {
      per_page: 100,
      sort: "updated",
    });
    return repos.slice(0, 500).map((r) => ({
      fullName: r.full_name,
      defaultBranch: r.default_branch,
      private: r.private,
      canPush: !!r.permissions?.push,
    }));
  } catch (err) {
    wrapGithubError(err, "listing repositories");
  }
}

export async function listBranches(octokit: Octokit, ref: RepoRef) {
  try {
    const branches = await octokit.paginate(octokit.rest.repos.listBranches, { owner: ref.owner, repo: ref.repo, per_page: 100 });
    return branches.slice(0, 1000).map((b) => b.name);
  } catch (err) {
    wrapGithubError(err, "listing branches");
  }
}

export async function getBranchHead(octokit: Octokit, ref: RepoRef, branch: string): Promise<string> {
  try {
    const r = await octokit.rest.git.getRef({ owner: ref.owner, repo: ref.repo, ref: `heads/${branch}` });
    return r.data.object.sha;
  } catch (err) {
    if ((err as any)?.status === 404) throw new AppError(`Base branch "${branch}" does not exist in ${ref.full}.`, 404);
    wrapGithubError(err, `resolving branch ${branch}`);
  }
}

export async function branchExists(octokit: Octokit, ref: RepoRef, branch: string): Promise<string | null> {
  try {
    const r = await octokit.rest.git.getRef({ owner: ref.owner, repo: ref.repo, ref: `heads/${branch}` });
    return r.data.object.sha;
  } catch (err) {
    if ((err as any)?.status === 404) return null;
    wrapGithubError(err, `checking branch ${branch}`);
  }
}

export async function getRepoHtmlUrl(octokit: Octokit, ref: RepoRef): Promise<string> {
  try {
    return (await octokit.rest.repos.get({ owner: ref.owner, repo: ref.repo })).data.html_url;
  } catch (err) {
    wrapGithubError(err, "reading repository");
  }
}

/* ------------------------------------------------------------------ */
/* Repository snapshot (read-only working copy for the agent)          */
/* ------------------------------------------------------------------ */

const snapshotLocks = new Map<string, Promise<string>>();

/** Downloads (once) and extracts the repository tarball at `sha`. Returns the local directory. */
export async function ensureRepoSnapshot(octokit: Octokit, ref: RepoRef, sha: string): Promise<string> {
  const repoDir = path.join(repoCacheDir(), `${ref.owner}__${ref.repo}`);
  const dir = path.join(repoDir, sha);
  const marker = path.join(dir, ".spechub-snapshot-complete");
  if (fsSync.existsSync(marker)) return dir;

  const key = `${ref.full}@${sha}`;
  const pending = snapshotLocks.get(key);
  if (pending) return pending;

  const job = (async () => {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    let data: ArrayBuffer;
    try {
      const res = await octokit.rest.repos.downloadTarballArchive({ owner: ref.owner, repo: ref.repo, ref: sha });
      data = res.data as ArrayBuffer;
    } catch (err) {
      wrapGithubError(err, "downloading repository archive");
    }
    const tarFile = path.join(repoDir, `${sha}.tar.gz`);
    await fs.writeFile(tarFile, Buffer.from(data));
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

export interface ExistingSpecLocation {
  repository: string; // owner/repo
  source: "base-branch" | "branch";
  ref: string; // branch name
  path: string; // openspec/changes/<id> (may be inside archive/)
  changeId: string;
  archived: boolean;
  url: string;
}

export interface ExistingDetection {
  specs: ExistingSpecLocation[];
  branches: { repository: string; name: string; url: string }[];
  /** Repositories that could not be checked (multi-repository projects). */
  errors?: string[];
}

function keyPattern(issueKey: string) {
  const k = issueKey.toLowerCase().replace(/[^a-z0-9]/g, "[-_]?");
  // matches "dev-142-foo", "2025-01-01-dev-142-foo"; avoids dev-1420 when looking for dev-142
  return new RegExp(`(^|[-_/])${k}(?![0-9])`, "i");
}

export async function detectExisting(octokit: Octokit, ref: RepoRef, baseBranch: string, issueKey: string): Promise<ExistingDetection> {
  const htmlUrl = await getRepoHtmlUrl(octokit, ref);
  const pattern = keyPattern(issueKey);

  // Branches that reference the ticket key
  const branchNames = new Set<string>();
  for (const prefix of [`heads/feature/${issueKey}`, `heads/feature/${issueKey.toLowerCase()}`]) {
    try {
      const refs = await octokit.rest.git.listMatchingRefs({ owner: ref.owner, repo: ref.repo, ref: prefix });
      for (const r of refs.data) {
        const name = r.ref.replace(/^refs\/heads\//, "");
        if (pattern.test(name)) branchNames.add(name);
      }
    } catch {
      /* ignore */
    }
  }
  const branches = [...branchNames].map((name) => ({ repository: ref.full, name, url: `${htmlUrl}/tree/${encodeURI(name)}` }));

  const specs: ExistingSpecLocation[] = [];
  const scan = async (branch: string, source: ExistingSpecLocation["source"]) => {
    let tree: { path?: string; type?: string }[] = [];
    try {
      const head = await branchExists(octokit, ref, branch);
      if (!head) return;
      const res = await octokit.rest.git.getTree({ owner: ref.owner, repo: ref.repo, tree_sha: head, recursive: "true" });
      tree = res.data.tree;
    } catch {
      return;
    }
    const seen = new Set<string>();
    for (const entry of tree) {
      const m = entry.path?.match(/^openspec\/changes\/(?:(archive)\/)?([^/]+)\//);
      if (!m) continue;
      const dir = m[1] ? `openspec/changes/archive/${m[2]}` : `openspec/changes/${m[2]}`;
      if (seen.has(dir) || !pattern.test(m[2])) continue;
      seen.add(dir);
      specs.push({
        repository: ref.full,
        source,
        ref: branch,
        path: dir,
        changeId: m[2],
        archived: !!m[1],
        url: `${htmlUrl}/tree/${encodeURI(branch)}/${dir}`,
      });
    }
  };
  await scan(baseBranch, "base-branch");
  for (const b of branches) await scan(b.name, "branch");
  return { specs, branches };
}

/** Reads all files below `dirPath` at `branch`. Returns paths relative to dirPath. */
export async function readRemoteDirectory(octokit: Octokit, ref: RepoRef, branch: string, dirPath: string) {
  const head = await getBranchHead(octokit, ref, branch);
  const tree = (await octokit.rest.git.getTree({ owner: ref.owner, repo: ref.repo, tree_sha: head, recursive: "true" })).data.tree;
  const prefix = dirPath.replace(/\/+$/, "") + "/";
  const files: { path: string; content: string }[] = [];
  for (const entry of tree) {
    if (entry.type !== "blob" || !entry.path?.startsWith(prefix) || !entry.sha) continue;
    const blob = await octokit.rest.git.getBlob({ owner: ref.owner, repo: ref.repo, file_sha: entry.sha });
    files.push({ path: entry.path.slice(prefix.length), content: Buffer.from(blob.data.content, "base64").toString("utf8") });
  }
  return { files, headSha: head };
}

/* ------------------------------------------------------------------ */
/* Publishing                                                          */
/* ------------------------------------------------------------------ */

export interface PublishResult {
  branch: string;
  commitSha: string;
  baseSha: string;
  branchUrl: string;
  addedConfig: boolean;
}

/**
 * Creates `branch` from `baseBranch` with a single commit containing `files`.
 * Never overwrites an existing branch.
 */
export async function publishBranch(
  octokit: Octokit,
  ref: RepoRef,
  opts: { baseBranch: string; branch: string; message: string; files: { path: string; content: string }[]; ensureOpenspecConfig?: string },
): Promise<PublishResult> {
  const { owner, repo } = ref;
  if (await branchExists(octokit, ref, opts.branch)) {
    throw new AppError(`Branch "${opts.branch}" already exists in ${ref.full}. It will not be overwritten.`, 409, "BRANCH_EXISTS");
  }
  const baseSha = await getBranchHead(octokit, ref, opts.baseBranch);
  try {
    const baseCommit = await octokit.rest.git.getCommit({ owner, repo, commit_sha: baseSha });
    const files = [...opts.files];
    let addedConfig = false;
    if (opts.ensureOpenspecConfig) {
      try {
        await octokit.rest.repos.getContent({ owner, repo, path: "openspec/config.yaml", ref: baseSha });
      } catch (err) {
        if ((err as any)?.status === 404) {
          files.push({ path: "openspec/config.yaml", content: opts.ensureOpenspecConfig });
          addedConfig = true;
        } else throw err;
      }
    }
    const tree = await octokit.rest.git.createTree({
      owner,
      repo,
      base_tree: baseCommit.data.tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: "100644" as const, type: "blob" as const, content: f.content })),
    });
    const commit = await octokit.rest.git.createCommit({
      owner,
      repo,
      message: opts.message,
      tree: tree.data.sha,
      parents: [baseSha],
    });
    try {
      await octokit.rest.git.createRef({ owner, repo, ref: `refs/heads/${opts.branch}`, sha: commit.data.sha });
    } catch (err) {
      if ((err as any)?.status === 422) {
        throw new AppError(`Branch "${opts.branch}" already exists in ${ref.full}. It will not be overwritten.`, 409, "BRANCH_EXISTS");
      }
      throw err;
    }
    const htmlUrl = await getRepoHtmlUrl(octokit, ref);
    return {
      branch: opts.branch,
      commitSha: commit.data.sha,
      baseSha,
      branchUrl: `${htmlUrl}/tree/${encodeURI(opts.branch)}`,
      addedConfig,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    wrapGithubError(err, "creating the feature branch");
  }
}

export function parseRepo(full: string): RepoRef {
  const [owner, repo] = full.split("/");
  if (!owner || !repo) throw new AppError(`Invalid repository "${full}" – expected owner/repo.`);
  return { owner, repo, full: `${owner}/${repo}` };
}
