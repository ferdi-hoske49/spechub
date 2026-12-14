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
import { issueKeysIn } from "@/lib/jira/keys";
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

/** Branches whose name carries exactly this ticket key (any prefix: feature/, feat/, fix/, none …; FITUT-89 does not match FITUT-895). */
export async function findTicketBranches(scm: ScmProvider, fullName: string, issueKey: string): Promise<string[]> {
  const key = issueKey.toUpperCase();
  const names = await scm.searchBranches(fullName, key);
  return names.filter((n) => issueKeysIn(n).includes(key)).sort();
}

/** OpenSpec change folders (`openspec/changes/<id>` or `openspec/changes/archive/<id>`) of a file list. */
function changeFolders(files: string[]): Map<string, { id: string; archived: boolean }> {
  const out = new Map<string, { id: string; archived: boolean }>();
  for (const f of files) {
    const m = f.match(/^openspec\/changes\/(?:(archive)\/)?([^/]+)\//);
    if (!m) continue;
    const dir = m[1] ? `openspec/changes/archive/${m[2]}` : `openspec/changes/${m[2]}`;
    if (!out.has(dir)) out.set(dir, { id: m[2], archived: !!m[1] });
  }
  return out;
}

/**
 * Specs and branches of a ticket in one repository. Specs belong to the ticket when their folder name carries the key
 * (on the base branch or a ticket branch), or when the folder was added on the ticket branch: it is neither where the branch
 * forked off the base branch (merge base) nor on the base branch now (active or archived) – work started outside SpecHub
 * rarely names the folder after the ticket.
 */
export async function detectExisting(scm: ScmProvider, fullName: string, baseBranch: string, issueKey: string): Promise<ExistingDetection> {
  const { webUrl } = await scm.getRepo(fullName);
  const pattern = keyPattern(issueKey);
  const names = await findTicketBranches(scm, fullName, issueKey).catch(() => [] as string[]);

  const specs: ExistingSpecLocation[] = [];
  const filesAt = async (branch: string, sha?: string | null): Promise<{ head: string | null; files: string[] }> => {
    try {
      const head = sha ?? (await scm.branchHead(fullName, branch));
      return { head, files: head ? await scm.listFiles(fullName, head, "openspec/changes") : [] };
    } catch {
      return { head: null, files: [] };
    }
  };

  const base = await filesAt(baseBranch);
  const baseFolders = changeFolders(base.files);
  const plain = (id: string) => id.replace(/^\d{4}-\d{2}-\d{2}-/, "");
  const onBase = new Set([...baseFolders.values()].map((f) => plain(f.id)));
  for (const [dir, f] of baseFolders) {
    if (!pattern.test(f.id)) continue;
    specs.push({ provider: scm.kind, repository: fullName, source: "base-branch", ref: baseBranch, path: dir, changeId: f.id, archived: f.archived, url: scm.treeUrl(webUrl, baseBranch, dir), matchedBy: "name" });
  }

  const branches = await Promise.all(
    names.map(async (name) => {
      const at = await filesAt(name);
      // Folders that existed when the branch was created (and were maybe removed on the base branch since) are not the ticket's.
      const forkSha = at.head && base.head ? await scm.mergeBase(fullName, base.head, at.head) : null;
      const atFork = forkSha && forkSha !== base.head ? new Set([...changeFolders((await filesAt(name, forkSha)).files).values()].map((f) => plain(f.id))) : new Set<string>();
      for (const [dir, f] of changeFolders(at.files)) {
        const byName = pattern.test(f.id);
        const added = !f.archived && !onBase.has(plain(f.id)) && !atFork.has(plain(f.id));
        if (!byName && !added) continue;
        specs.push({ provider: scm.kind, repository: fullName, source: "branch", ref: name, path: dir, changeId: f.id, archived: f.archived, url: scm.treeUrl(webUrl, name, dir), matchedBy: byName ? "name" : "branch" });
      }
      const pr = await scm.findPullRequest(fullName, name, { anyState: true }).catch(() => null);
      return {
        provider: scm.kind,
        repository: fullName,
        name,
        url: scm.treeUrl(webUrl, name),
        headSha: at.head,
        mr: pr ? { number: pr.number, url: pr.url, state: pr.state ?? "open", draft: pr.draft } : null,
      };
    }),
  );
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
  opts: {
    baseBranch: string;
    branch: string;
    message: string;
    files: { path: string; content: string }[];
    /** Further files depending on the base branch's content (read at the base commit), e.g. OpenSpec setup files. */
    setupFiles?: (read: (path: string) => Promise<string | null>) => Promise<{ path: string; content: string }[]>;
  },
): Promise<PublishResult> {
  if (await scm.branchHead(fullName, opts.branch)) {
    throw new AppError(`Branch "${opts.branch}" already exists in ${fullName}. It will not be overwritten.`, 409, "BRANCH_EXISTS");
  }
  const baseSha = await requireBranchHead(scm, fullName, opts.baseBranch);
  const setup = opts.setupFiles ? await opts.setupFiles((p) => scm.readFile(fullName, baseSha, p)) : [];
  const own = new Set(opts.files.map((f) => f.path));
  const files = [...opts.files, ...setup.filter((f) => !own.has(f.path))];
  const addedConfig = setup.some((f) => f.path === "openspec/config.yaml");
  const { commitSha } = await scm.createBranchWithCommit(fullName, { branch: opts.branch, baseSha, message: opts.message, files });
  const { webUrl } = await scm.getRepo(fullName);
  return { branch: opts.branch, commitSha, baseSha, branchUrl: scm.treeUrl(webUrl, opts.branch), addedConfig };
}
