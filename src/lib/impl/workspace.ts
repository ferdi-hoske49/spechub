import "server-only";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AppError } from "@/lib/errors";
import { dataDir } from "@/lib/paths";
import { ensureRepoSnapshot, type ScmProvider } from "@/lib/scm";
import type { CommitFileChange } from "@/lib/scm/types";
import { git, gitShowBuffer } from "./git";

const execFileAsync = promisify(execFile);
const META_FILE = "spechub.json"; // inside .git/

/**
 * Implementation workspaces: one directory per change with
 *  - a local git working copy per implementation repository (extracted from the feature branch archive, local history only –
 *    commits are pushed back through the GitHub/GitLab API, so no Git credentials exist on disk), and
 *  - a read-only copy per context repository.
 */
export function workspacesDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.SPECHUB_WORKSPACE_DIR ?? path.join(dataDir(), "workspaces"));
}

export function changeWorkspaceDir(specChangeId: string): string {
  return path.join(workspacesDir(), specChangeId);
}

/** Directory names inside the change workspace: the last path segment, disambiguated when two repositories share it. */
export function repoDirNames(fullNames: string[]): Map<string, string> {
  const last = (n: string) => n.split("/").pop()!.replace(/[^A-Za-z0-9_.-]/g, "_");
  const counts = new Map<string, number>();
  for (const n of fullNames) counts.set(last(n), (counts.get(last(n)) ?? 0) + 1);
  return new Map(fullNames.map((n) => [n, counts.get(last(n))! > 1 ? n.replace(/[^A-Za-z0-9_.-]+/g, "-") : last(n)]));
}

export interface WorkspaceMeta {
  /** Full path of the repository (owner/repo or group/sub/project). */
  repository: string;
  branch: string;
  /** Remote feature branch head the workspace is in sync with (= parent of the next pushed commit). */
  remoteHeadSha: string;
  /** Local commit that corresponds to remoteHeadSha. */
  syncedLocalSha: string;
  /** First local commit (feature branch state when the workspace was created) – base of the diff view. */
  originLocalSha: string;
  setupHash?: string;
  /** Setup fingerprints of sub-projects (path → hash). */
  setupHashes?: Record<string, string>;
}

export async function readMeta(dir: string): Promise<WorkspaceMeta | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, ".git", META_FILE), "utf8")) as WorkspaceMeta;
  } catch {
    return null;
  }
}

export async function writeMeta(dir: string, meta: WorkspaceMeta) {
  await fs.writeFile(path.join(dir, ".git", META_FILE), JSON.stringify(meta, null, 2));
}

async function extractArchive(scm: ScmProvider, fullName: string, sha: string, into: string) {
  await fs.mkdir(into, { recursive: true });
  const data = await scm.downloadTarball(fullName, sha);
  const tarFile = path.join(os.tmpdir(), `spechub-${process.pid}-${Date.now()}.tar.gz`);
  await fs.writeFile(tarFile, data);
  try {
    await execFileAsync("tar", ["-xzf", tarFile, "-C", into, "--strip-components=1"], { maxBuffer: 64 * 1024 * 1024 });
  } finally {
    await fs.rm(tarFile, { force: true });
  }
}

async function listFilesRecursive(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(p);
      else out.push(p);
    }
  };
  await walk("");
  return out;
}

/** Stages exactly the given files (also those matching .gitignore) plus all other non-ignored changes. */
async function stageFiles(dir: string, files: string[]) {
  await git(dir, ["add", "-A"]);
  if (!files.length) return;
  const list = path.join(dir, ".git", "spechub-add-list");
  await fs.writeFile(list, files.join("\0"));
  try {
    await git(dir, ["add", "-f", "--pathspec-from-file", list, "--pathspec-file-nul"]);
  } finally {
    await fs.rm(list, { force: true });
  }
}

async function head(dir: string) {
  return (await git(dir, ["rev-parse", "HEAD"])).stdout.trim();
}

export interface WorkspaceState {
  exists: boolean;
  dirty: boolean;
  /** Local commits not yet pushed. */
  unpushed: number;
  meta: WorkspaceMeta | null;
}

export async function workspaceState(dir: string): Promise<WorkspaceState> {
  const meta = fsSync.existsSync(path.join(dir, ".git")) ? await readMeta(dir) : null;
  if (!meta) return { exists: false, dirty: false, unpushed: 0, meta: null };
  const status = await git(dir, ["status", "--porcelain"], { allowFail: true });
  const count = await git(dir, ["rev-list", "--count", `${meta.syncedLocalSha}..HEAD`], { allowFail: true });
  return { exists: true, dirty: status.stdout.trim().length > 0, unpushed: Number(count.stdout.trim()) || 0, meta };
}

/**
 * Creates the working copy of the feature branch, or brings an existing one up to date with the remote branch
 * (in place, so installed dependencies and build caches survive). Never discards local work.
 */
export async function prepareImplRepo(opts: { scm: ScmProvider; fullName: string; branch: string; dir: string }): Promise<{ meta: WorkspaceMeta; action: "created" | "synced" | "unchanged" }> {
  const { scm, fullName, branch, dir } = opts;
  const remoteHead = await scm.branchHead(fullName, branch);
  if (!remoteHead) throw new AppError(`Feature branch "${branch}" does not exist in ${fullName} (anymore).`, 404);

  const state = await workspaceState(dir);
  if (!state.exists) {
    await fs.rm(dir, { recursive: true, force: true });
    await extractArchive(scm, fullName, remoteHead, dir);
    await git(dir, ["init", "-q", "-b", branch]);
    await git(dir, ["config", "core.autocrlf", "false"]);
    await git(dir, ["config", "commit.gpgsign", "false"]);
    await stageFiles(dir, await listFilesRecursive(dir).then((f) => f.filter((x) => !x.startsWith(".git/"))));
    await git(dir, ["commit", "-q", "--no-verify", "--allow-empty", "-m", `SpecHub: ${branch} @ ${remoteHead.slice(0, 12)} (remote state)`]);
    const local = await head(dir);
    const meta: WorkspaceMeta = { repository: fullName, branch, remoteHeadSha: remoteHead, syncedLocalSha: local, originLocalSha: local };
    await writeMeta(dir, meta);
    return { meta, action: "created" };
  }

  const meta = state.meta!;
  if (meta.remoteHeadSha === remoteHead) return { meta, action: "unchanged" };
  if (state.dirty || state.unpushed > 0) {
    throw new AppError(
      `The feature branch ${branch} in ${fullName} has new remote commits and the SpecHub workspace has unpushed local work. Nothing was overwritten – push is impossible without a merge. Reset the workspace (discards the local work) or integrate the changes manually.`,
      409,
      "BRANCH_MOVED",
    );
  }
  // Fast-forward in place: replace tracked files with the remote state, keep ignored files (node_modules, build output).
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spechub-sync-"));
  try {
    await extractArchive(scm, fullName, remoteHead, tmp);
    const tracked = (await git(dir, ["ls-files", "-z"])).stdout.split("\0").filter(Boolean);
    for (const f of tracked) await fs.rm(path.join(dir, f), { force: true });
    await fs.cp(tmp, dir, { recursive: true, force: true });
    await stageFiles(dir, await listFilesRecursive(tmp));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
  await git(dir, ["commit", "-q", "--no-verify", "--allow-empty", "-m", `SpecHub: sync with remote ${branch} @ ${remoteHead.slice(0, 12)}`]);
  const next: WorkspaceMeta = { ...meta, remoteHeadSha: remoteHead, syncedLocalSha: await head(dir) };
  await writeMeta(dir, next);
  return { meta: next, action: "synced" };
}

/** Read-only copy of a context repository (base branch snapshot). */
export async function prepareContextRepo(opts: { scm: ScmProvider; fullName: string; sha: string; dir: string }) {
  const marker = path.join(opts.dir, ".spechub-context");
  if (fsSync.existsSync(marker) && (await fs.readFile(marker, "utf8")).trim() === opts.sha) return;
  await makeWritable(opts.dir);
  await fs.rm(opts.dir, { recursive: true, force: true });
  const snapshot = await ensureRepoSnapshot(opts.scm, opts.fullName, opts.sha);
  await fs.cp(snapshot, opts.dir, { recursive: true, filter: (src) => !src.endsWith(".spechub-snapshot-complete") });
  await fs.writeFile(marker, opts.sha);
  await execFileAsync("chmod", ["-R", "a-w", opts.dir]).catch(() => null);
}

async function makeWritable(dir: string) {
  if (fsSync.existsSync(dir)) await execFileAsync("chmod", ["-R", "u+w", dir]).catch(() => null);
}

/** Implementation workspaces of a change: repository full name → directory. */
export async function findImplWorkspaces(specChangeId: string): Promise<Map<string, string>> {
  const root = changeWorkspaceDir(specChangeId);
  const out = new Map<string, string>();
  let entries: fsSync.Dirent[] = [];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    const meta = await readMeta(dir);
    if (meta?.repository) out.set(meta.repository.toLowerCase(), dir);
  }
  return out;
}

export async function removeWorkspace(specChangeId: string) {
  const dir = changeWorkspaceDir(specChangeId);
  await makeWritable(dir);
  await fs.rm(dir, { recursive: true, force: true });
}

export async function removeRepoWorkspace(dir: string) {
  await makeWritable(dir);
  await fs.rm(dir, { recursive: true, force: true });
}

/** Untracked, not ignored paths (untracked directories collapsed to one entry). */
async function untrackedPaths(dir: string): Promise<Set<string>> {
  const res = await git(dir, ["ls-files", "--others", "--exclude-standard", "--directory", "-z"], { allowFail: true, maxBuffer: 32 * 1024 * 1024 });
  return new Set(res.code === 0 ? res.stdout.split("\0").filter(Boolean) : []);
}

/**
 * Runs `fn` (a setup or check command) and keeps the files it creates out of git: new untracked paths are added to
 * .git/info/exclude, so lock files, node_modules, caches or coverage reports of SpecHub's own commands never end up in
 * the "remaining changes" commit when the repository's .gitignore does not cover them.
 */
export async function excludingCreatedFiles<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const before = await untrackedPaths(dir);
  try {
    return await fn();
  } finally {
    const created = [...(await untrackedPaths(dir))].filter((p) => !before.has(p));
    if (created.length) {
      const file = path.join(dir, ".git", "info", "exclude");
      await fs.mkdir(path.dirname(file), { recursive: true });
      const escape = (p: string) => "/" + p.replace(/([\\*?[\]!#])/g, "\\$1");
      await fs.appendFile(file, `\n# created by SpecHub setup/check commands\n${created.map(escape).join("\n")}\n`);
    }
  }
}

/** Files changed since the workspace was created (committed, uncommitted and untracked). */
export async function changedSinceOrigin(dir: string): Promise<string[]> {
  const meta = await readMeta(dir);
  const files = new Set<string>();
  if (meta?.originLocalSha) {
    const res = await git(dir, ["diff", "--name-only", "-z", meta.originLocalSha], { allowFail: true, maxBuffer: 32 * 1024 * 1024 });
    for (const f of res.stdout.split("\0")) if (f) files.add(f);
  }
  const untracked = await git(dir, ["ls-files", "--others", "--exclude-standard", "-z"], { allowFail: true, maxBuffer: 32 * 1024 * 1024 });
  for (const f of untracked.stdout.split("\0")) if (f) files.add(f);
  return [...files];
}

/** Commits everything that is left uncommitted (respects .gitignore). Returns false when there was nothing to commit. */
export async function commitAll(dir: string, message: string): Promise<boolean> {
  await git(dir, ["add", "-A"]);
  const staged = await git(dir, ["diff", "--cached", "--quiet"], { allowFail: true });
  if (staged.code === 0) return false;
  await git(dir, ["commit", "-q", "--no-verify", "-m", message]);
  return true;
}

export interface DiffFile {
  path: string;
  action: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  binary: boolean;
}

/** Files changed in the workspace compared to the feature branch state it started from (committed + uncommitted). */
export async function diffFiles(dir: string): Promise<DiffFile[]> {
  const meta = await readMeta(dir);
  if (!meta) return [];
  const numstat = (await git(dir, ["diff", "--no-renames", "--numstat", "-z", meta.originLocalSha], { allowFail: true })).stdout.split("\0").filter(Boolean);
  const status = (await git(dir, ["diff", "--no-renames", "--name-status", "-z", meta.originLocalSha], { allowFail: true })).stdout.split("\0").filter(Boolean);
  const actions = new Map<string, DiffFile["action"]>();
  for (let i = 0; i + 1 < status.length; i += 2) actions.set(status[i + 1], status[i] === "A" ? "added" : status[i] === "D" ? "deleted" : "modified");
  const out: DiffFile[] = [];
  for (const line of numstat) {
    const [a, d, ...rest] = line.split("\t");
    const p = rest.join("\t");
    out.push({ path: p, action: actions.get(p) ?? "modified", additions: Number(a) || 0, deletions: Number(d) || 0, binary: a === "-" });
  }
  const untracked = (await git(dir, ["ls-files", "--others", "--exclude-standard", "-z"], { allowFail: true })).stdout.split("\0").filter(Boolean);
  for (const p of untracked) {
    let lines = 0;
    try {
      const buf = await fs.readFile(path.join(dir, p));
      lines = buf.includes(0) ? 0 : buf.toString("utf8").split("\n").length;
    } catch {
      /* ignore */
    }
    out.push({ path: p, action: "added", additions: lines, deletions: 0, binary: false });
  }
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

/** Unified diff of one file against the start of the workspace (max ~400 KB). */
export async function fileDiff(dir: string, filePath: string): Promise<string> {
  const meta = await readMeta(dir);
  if (!meta) throw new AppError("The workspace does not exist (anymore).", 404);
  if (filePath.split("/").includes("..")) throw new AppError("Invalid path.");
  let out = (await git(dir, ["diff", "--no-renames", meta.originLocalSha, "--", filePath], { allowFail: true })).stdout;
  if (!out) {
    // untracked file → diff against /dev/null
    out = (await git(dir, ["diff", "--no-index", "--", "/dev/null", filePath], { allowFail: true })).stdout;
  }
  return out.length > 400_000 ? out.slice(0, 400_000) + "\n… (diff truncated)" : out;
}

export interface PushedCommit {
  localSha: string;
  remoteSha: string;
  subject: string;
  files: number;
}

/**
 * Replays the local commits since the last sync as commits on the remote feature branch (GitHub/GitLab API, fast-forward only).
 * The metadata is updated after every commit, so an interrupted push can simply be repeated.
 */
export async function pushWorkspace(opts: { scm: ScmProvider; fullName: string; dir: string; onCommit?: (c: PushedCommit) => void }): Promise<{ pushed: PushedCommit[]; remoteHeadSha: string; skipped: string[] }> {
  const { scm, fullName, dir } = opts;
  let meta = await readMeta(dir);
  if (!meta) throw new AppError("The workspace does not exist (anymore).", 404);
  const commits = (await git(dir, ["rev-list", "--reverse", "--first-parent", `${meta.syncedLocalSha}..HEAD`])).stdout.split("\n").filter(Boolean);
  const pushed: PushedCommit[] = [];
  const skipped: string[] = [];
  let parent = meta.syncedLocalSha;
  for (const c of commits) {
    const raw = (await git(dir, ["diff-tree", "-r", "--no-renames", "--raw", "-z", parent, c])).stdout.split("\0").filter(Boolean);
    const changes: CommitFileChange[] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [srcMode, dstMode, , , status] = raw[i].replace(/^:/, "").split(" ");
      const p = raw[i + 1];
      const mode = status === "D" ? srcMode : dstMode;
      if (mode === "120000" || mode === "160000") {
        skipped.push(`${p} (${mode === "120000" ? "symlink" : "submodule"})`);
        continue;
      }
      if (status === "D") changes.push({ path: p, action: "delete" });
      else changes.push({ path: p, action: status === "A" ? "create" : "update", content: await gitShowBuffer(dir, c, p), executable: dstMode === "100755" });
    }
    if (changes.length) {
      const message = (await git(dir, ["log", "-1", "--format=%B", c])).stdout.trim() || "Implementation (SpecHub)";
      const { commitSha } = await scm.commitToBranch(fullName, { branch: meta.branch, expectedHeadSha: meta.remoteHeadSha, message, changes });
      const entry = { localSha: c, remoteSha: commitSha, subject: message.split("\n")[0], files: changes.length };
      pushed.push(entry);
      meta = { ...meta, remoteHeadSha: commitSha, syncedLocalSha: c };
      opts.onCommit?.(entry);
    } else {
      meta = { ...meta, syncedLocalSha: c };
    }
    await writeMeta(dir, meta);
    parent = c;
  }
  return { pushed, remoteHeadSha: meta.remoteHeadSha, skipped };
}

/** Local commits since the start of the workspace (newest first). */
export async function localLog(dir: string, max = 30): Promise<{ sha: string; subject: string; pushed: boolean }[]> {
  const meta = await readMeta(dir);
  if (!meta) return [];
  const all = (await git(dir, ["log", `--max-count=${max}`, "--format=%H%x09%s", `${meta.originLocalSha}..HEAD`], { allowFail: true })).stdout.split("\n").filter(Boolean);
  const unpushed = new Set((await git(dir, ["rev-list", `${meta.syncedLocalSha}..HEAD`], { allowFail: true })).stdout.split("\n").filter(Boolean));
  return all.map((l) => {
    const [sha, ...s] = l.split("\t");
    return { sha, subject: s.join("\t"), pushed: !unpushed.has(sha) };
  });
}
