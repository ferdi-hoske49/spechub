import "server-only";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Read-only access to an extracted repository snapshot.
 * All paths are repository-relative and are checked against traversal.
 */

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "out",
  "coverage",
  ".turbo",
  ".cache",
  "vendor",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".gradle",
  ".idea",
  ".vscode",
  "bin",
  "obj",
]);
const IGNORED_FILES = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|Cargo\.lock|poetry\.lock|composer\.lock|\.spechub-snapshot-complete)$/;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|svgz|pdf|zip|gz|tgz|tar|jar|war|class|so|dylib|dll|exe|bin|woff2?|ttf|otf|eot|mp[34]|mov|avi|wasm|lockb|sqlite|db)$/i;

const MAX_READ_BYTES = 200_000;
const MAX_SEARCH_FILE_BYTES = 1_000_000;

export class RepoWorkspace {
  constructor(public readonly root: string) {}

  resolve(rel: string): string {
    const clean = (rel || ".").replace(/^\/+/, "");
    const abs = path.resolve(this.root, clean);
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) {
      throw new Error(`Path "${rel}" is outside of the repository.`);
    }
    return abs;
  }

  /** Tree listing (directories end with "/"). */
  async list(rel = ".", maxDepth = 2, maxEntries = 400): Promise<{ entries: string[]; truncated: boolean }> {
    const start = this.resolve(rel);
    const stat = await fs.stat(start).catch(() => null);
    if (!stat) throw new Error(`Path not found: ${rel}`);
    if (!stat.isDirectory()) return { entries: [path.relative(this.root, start)], truncated: false };
    const entries: string[] = [];
    let truncated = false;
    const walk = async (dir: string, depth: number) => {
      if (truncated) return;
      const items = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      for (const item of items) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        const abs = path.join(dir, item.name);
        const relPath = path.relative(this.root, abs);
        if (item.isDirectory()) {
          if (IGNORED_DIRS.has(item.name)) continue;
          entries.push(relPath + "/");
          if (depth < maxDepth) await walk(abs, depth + 1);
        } else if (item.isFile()) {
          if (IGNORED_FILES.test(relPath)) continue;
          entries.push(relPath);
        }
      }
    };
    await walk(start, 1);
    return { entries, truncated };
  }

  async read(rel: string, offset = 1, limit = 400): Promise<{ text: string; totalLines: number; truncated: boolean }> {
    const abs = this.resolve(rel);
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat) throw new Error(`File not found: ${rel}`);
    if (stat.isDirectory()) throw new Error(`"${rel}" is a directory – use list_repository_files.`);
    if (BINARY_EXT.test(abs)) throw new Error(`"${rel}" looks like a binary file.`);
    const buf = await fs.readFile(abs);
    if (buf.subarray(0, 8000).includes(0)) throw new Error(`"${rel}" looks like a binary file.`);
    const lines = buf.subarray(0, MAX_READ_BYTES * 5).toString("utf8").split("\n");
    const from = Math.max(1, offset);
    const slice = lines.slice(from - 1, from - 1 + Math.max(1, Math.min(limit, 2000)));
    let text = slice.map((l, i) => `${String(from + i).padStart(5)}| ${l}`).join("\n");
    let truncated = from - 1 + slice.length < lines.length;
    if (text.length > MAX_READ_BYTES) {
      text = text.slice(0, MAX_READ_BYTES);
      truncated = true;
    }
    return { text, totalLines: lines.length, truncated };
  }

  async *walkFiles(rel = "."): AsyncGenerator<string> {
    const start = this.resolve(rel);
    const stack = [start];
    while (stack.length) {
      const dir = stack.pop()!;
      let items;
      try {
        items = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const item of items) {
        const abs = path.join(dir, item.name);
        if (item.isDirectory()) {
          if (!IGNORED_DIRS.has(item.name)) stack.push(abs);
        } else if (item.isFile()) {
          const relPath = path.relative(this.root, abs);
          if (!IGNORED_FILES.test(relPath) && !BINARY_EXT.test(relPath)) yield relPath;
        }
      }
    }
  }

  async search(opts: {
    query: string;
    regex?: boolean;
    caseSensitive?: boolean;
    path?: string;
    glob?: string;
    maxResults?: number;
  }): Promise<{ matches: string[]; filesScanned: number; truncated: boolean }> {
    const maxResults = Math.min(opts.maxResults ?? 80, 300);
    const flags = opts.caseSensitive ? "" : "i";
    const re = opts.regex ? new RegExp(opts.query, flags) : new RegExp(escapeRegex(opts.query), flags);
    const globRe = opts.glob ? globToRegex(opts.glob) : null;
    const matches: string[] = [];
    let filesScanned = 0;
    for await (const file of this.walkFiles(opts.path ?? ".")) {
      if (globRe && !globRe.test(file) && !globRe.test(path.basename(file))) continue;
      const abs = path.join(this.root, file);
      const stat = await fs.stat(abs);
      if (stat.size > MAX_SEARCH_FILE_BYTES) continue;
      const buf = await fs.readFile(abs);
      if (buf.subarray(0, 8000).includes(0)) continue;
      filesScanned++;
      const lines = buf.toString("utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          matches.push(`${file}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
          if (matches.length >= maxResults) return { matches, filesScanned, truncated: true };
        }
      }
    }
    return { matches, filesScanned, truncated: false };
  }

  async findPaths(query: string, max = 50): Promise<string[]> {
    const q = query.toLowerCase();
    const out: string[] = [];
    for await (const file of this.walkFiles(".")) {
      if (file.toLowerCase().includes(q)) {
        out.push(file);
        if (out.length >= max) break;
      }
    }
    return out;
  }

  async exists(rel: string): Promise<boolean> {
    return !!(await fs.stat(this.resolve(rel)).catch(() => null));
  }
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end > i) {
        re += "(" + glob.slice(i + 1, end).split(",").map(escapeRegex).join("|") + ")";
        i = end;
      } else re += "\\{";
    } else re += escapeRegex(c);
  }
  return new RegExp(`^${re}$`, "i");
}
