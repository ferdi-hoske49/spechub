import "server-only";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

export interface CommandSpec {
  name: string;
  command: string;
  source: "configured" | "detected";
  /** Shown instead of `command` (UI, prompts, MR body). */
  display?: string;
  /** Working directory relative to the repository root (sub-project); default: the root. */
  cwd?: string;
}

/** A project below the repository root (monorepo package, lambda, CDK app …) with its own build files. */
export interface Subproject {
  path: string;
  kind: string;
  setup: CommandSpec | null;
  checks: CommandSpec[];
}

export interface RepoCommands {
  setup: CommandSpec | null;
  checks: CommandSpec[];
  /**
   * Detected sub-projects (only when no checks are configured). The gate runs the checks of the
   * sub-projects the change touches – running all of them in a large monorepo would take hours.
   */
  subprojects: Subproject[];
}

export interface CommandResult {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** Last part of the combined stdout/stderr. */
  outputTail: string;
}

const CHECK_TIMEOUT_MS = Number(process.env.SPECHUB_CHECK_TIMEOUT_MS ?? 20 * 60_000);
const SETUP_TIMEOUT_MS = Number(process.env.SPECHUB_SETUP_TIMEOUT_MS ?? 30 * 60_000);
const KEEP_OUTPUT = 60_000;

/** Variables that must never reach repository code (build scripts, tests) or the agent's shell. */
export const SECRET_ENV_VARS = [
  "SPECHUB_SECRET_KEY",
  "SPECHUB_GITHUB_TOKEN",
  "SPECHUB_GITLAB_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITLAB_TOKEN",
  "LLM_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
];

export function commandEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1", NPM_CONFIG_FUND: "false", NPM_CONFIG_AUDIT: "false" };
  for (const k of SECRET_ENV_VARS) delete env[k];
  delete env.CLAUDECODE;
  // Next.js sets these for the server process; they would leak into the repositories' own builds.
  delete (env as Record<string, string | undefined>).NODE_ENV;
  delete env.__NEXT_PRIVATE_ORIGIN;
  delete env.NEXT_RUNTIME;
  return env;
}

/** Parses "name: command" lines (name optional). */
export function parseCommandLines(text: string | null | undefined, source: CommandSpec["source"] = "configured"): CommandSpec[] {
  return (text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l, i) => {
      const m = l.match(/^([A-Za-z0-9_.-]{1,40}):\s+(.+)$/);
      return m ? { name: m[1], command: m[2], source } : { name: `check-${i + 1}`, command: l, source };
    });
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

const exists = (dir: string, f: string) => fsSync.existsSync(path.join(dir, f));

const hasKeys = (v: unknown) => !!v && typeof v === "object" && Object.keys(v).length > 0;

/** Best-effort detection of setup and check commands from the build files of one project directory. */
export async function detectCommands(dir: string): Promise<{ setup: CommandSpec | null; checks: CommandSpec[]; kind: string | null }> {
  const d = (name: string, command: string): CommandSpec => ({ name, command, source: "detected" });
  const checks: CommandSpec[] = [];
  let setup: CommandSpec | null = null;

  const pkg = await readJson(path.join(dir, "package.json"));
  if (pkg) {
    const pm = exists(dir, "pnpm-lock.yaml") ? "pnpm" : exists(dir, "yarn.lock") ? "yarn" : exists(dir, "bun.lockb") || exists(dir, "bun.lock") ? "bun" : "npm";
    // No dependencies → nothing to install (an install would only create a lock file nobody asked for).
    const hasDeps = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some((k) => hasKeys(pkg[k])) || hasKeys(pkg.workspaces);
    setup = !hasDeps
      ? null
      : d(
          "install",
          pm === "npm"
            ? exists(dir, "package-lock.json")
              ? "npm ci --no-audit --no-fund"
              : "npm install --no-audit --no-fund --no-package-lock"
            : pm === "pnpm"
              ? "pnpm install --frozen-lockfile"
              : pm === "yarn"
                ? "yarn install --frozen-lockfile"
                : "bun install --frozen-lockfile",
        );
    const scripts = (pkg.scripts ?? {}) as Record<string, string>;
    const run = (s: string) => (pm === "npm" ? `npm run ${s}` : `${pm} run ${s}`);
    const pick = (...names: string[]) => names.find((n) => typeof scripts[n] === "string");
    const typecheck = pick("typecheck", "type-check", "check-types", "tsc");
    if (typecheck) checks.push(d("typecheck", run(typecheck)));
    else if (exists(dir, "tsconfig.json")) checks.push(d("typecheck", pm === "npm" ? "npx --no-install tsc --noEmit" : `${pm} exec tsc --noEmit`));
    const lint = pick("lint");
    if (lint) checks.push(d("lint", run(lint)));
    if (scripts.test && !/no test specified/.test(scripts.test)) checks.push(d("test", run("test")));
    const build = pick("build");
    if (build) checks.push(d("build", run(build)));
    return { setup, checks, kind: pm };
  }
  if (exists(dir, "pom.xml")) {
    const mvn = exists(dir, "mvnw") ? "./mvnw" : "mvn";
    return { setup: null, checks: [d("verify", `${mvn} -B -ntp verify`)], kind: "maven" };
  }
  if (exists(dir, "build.gradle") || exists(dir, "build.gradle.kts")) {
    const gradle = exists(dir, "gradlew") ? "./gradlew" : "gradle";
    return { setup: null, checks: [d("check", `${gradle} check --console=plain`)], kind: "gradle" };
  }
  if (exists(dir, "go.mod")) {
    return { setup: d("download", "go mod download"), checks: [d("build", "go build ./..."), d("vet", "go vet ./..."), d("test", "go test ./...")], kind: "go" };
  }
  if (exists(dir, "Cargo.toml")) {
    return { setup: null, checks: [d("build", "cargo build --all-targets"), d("test", "cargo test")], kind: "cargo" };
  }
  if (exists(dir, "pyproject.toml") || exists(dir, "requirements.txt") || exists(dir, "setup.py")) {
    const pyproject = exists(dir, "pyproject.toml") ? await fs.readFile(path.join(dir, "pyproject.toml"), "utf8") : "";
    // Poetry / uv manage their own virtualenv (and pick a matching Python version); plain projects use the system Python.
    const tool = exists(dir, "poetry.lock") || /\[tool\.poetry\]/.test(pyproject) ? "poetry" : exists(dir, "uv.lock") ? "uv" : null;
    const prefix = tool ? `${tool} run ` : "";
    if (tool === "poetry") setup = d("install", "poetry install --no-interaction");
    else if (tool === "uv") setup = d("install", "uv sync --frozen");
    if (/\[tool\.ruff/.test(pyproject) || exists(dir, "ruff.toml")) checks.push(d("lint", `${prefix}ruff check .`));
    if (/\[tool\.mypy/.test(pyproject) || exists(dir, "mypy.ini")) checks.push(d("typecheck", `${prefix}mypy .`));
    if (/pytest/.test(pyproject) || exists(dir, "tests") || exists(dir, "test") || exists(dir, "pytest.ini")) checks.push(d("test", `${prefix}${tool ? "pytest" : "python -m pytest"} -q`));
    return { setup, checks, kind: tool ?? "python" };
  }
  if (exists(dir, "Makefile")) {
    const mk = await fs.readFile(path.join(dir, "Makefile"), "utf8");
    for (const t of ["lint", "test", "build"]) if (new RegExp(`^${t}:`, "m").test(mk)) checks.push(d(t, `make ${t}`));
    return { setup, checks, kind: checks.length ? "make" : null };
  }
  return { setup, checks, kind: null };
}

const PROJECT_MARKERS = ["package.json", "pyproject.toml", "go.mod", "Cargo.toml", "pom.xml", "build.gradle", "build.gradle.kts"];
const SKIP_DIRS = new Set(["node_modules", "vendor", "dist", "build", "out", "target", "coverage", "cdk.out", "__pycache__", "venv", "env", "openspec", "site-packages"]);
const MAX_SUBPROJECT_DEPTH = 4;
const MAX_SUBPROJECTS = 200;

/** Directories below the root (depth ≤ 4) that contain their own build files. */
export async function findSubprojects(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (rel: string, depth: number) => {
    if (found.length >= MAX_SUBPROJECTS) return;
    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    if (rel && entries.some((e) => e.isFile() && PROJECT_MARKERS.includes(e.name))) found.push(rel);
    if (depth >= MAX_SUBPROJECT_DEPTH) return;
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      await walk(rel ? `${rel}/${e.name}` : e.name, depth + 1);
    }
  };
  await walk("", 0);
  return found.sort();
}

const shellQuote = (s: string) => (/^[A-Za-z0-9_./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** Scopes a sub-project command: runs in its directory, named and displayed with its path. */
function inSubproject(rel: string, c: CommandSpec): CommandSpec {
  return { ...c, name: `${rel}:${c.name}`, cwd: rel, display: `cd ${shellQuote(rel)} && ${c.display ?? c.command}` };
}

/** Configured commands win; otherwise the detected ones (root + sub-projects). */
export async function resolveCommands(dir: string, configured: { setupCommand?: string | null; checkCommands?: string | null }): Promise<RepoCommands> {
  const detected = await detectCommands(dir);
  const checks = parseCommandLines(configured.checkCommands);
  const setup = configured.setupCommand?.trim() ? { name: "setup", command: configured.setupCommand.trim(), source: "configured" as const } : detected.setup;
  if (checks.length) return { setup, checks, subprojects: [] };
  const subprojects: Subproject[] = [];
  for (const rel of await findSubprojects(dir)) {
    const sub = await detectCommands(path.join(dir, rel));
    if (!sub.kind || (!sub.checks.length && !sub.setup)) continue;
    subprojects.push({ path: rel, kind: sub.kind, setup: sub.setup && inSubproject(rel, sub.setup), checks: sub.checks.map((c) => inSubproject(rel, c)) });
  }
  return { setup, checks: detected.checks, subprojects };
}

/** Sub-projects containing at least one of the files (nearest enclosing sub-project wins). */
export function subprojectsOf(subprojects: Subproject[], files: string[]): Subproject[] {
  const byLength = [...subprojects].sort((a, b) => b.path.length - a.path.length);
  const hit = new Set<Subproject>();
  for (const f of files) {
    const s = byLength.find((x) => f.startsWith(x.path + "/"));
    if (s) hit.add(s);
  }
  return subprojects.filter((s) => hit.has(s));
}

/** Fingerprint that decides whether the setup must run again (command + lock files of its directory). */
export async function setupFingerprint(dir: string, setup: CommandSpec): Promise<string> {
  const cwd = path.join(dir, setup.cwd ?? "");
  const h = crypto.createHash("sha256").update(setup.command);
  for (const f of ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "go.sum", "requirements.txt", "poetry.lock", "uv.lock", "package.json", "pyproject.toml"]) {
    if (exists(cwd, f)) h.update(f).update(await fs.readFile(path.join(cwd, f)));
  }
  return h.digest("hex").slice(0, 16);
}

/** Runs one command in `dir` (or its `cwd` sub-directory; own process group, killed on timeout/abort). Never throws. */
export function runCommand(dir: string, spec: { name: string; command: string; display?: string; cwd?: string }, opts: { signal?: AbortSignal; timeoutMs?: number; setup?: boolean } = {}): Promise<CommandResult> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? (opts.setup ? SETUP_TIMEOUT_MS : CHECK_TIMEOUT_MS);
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    const child = spawn("/bin/sh", ["-c", spec.command], { cwd: path.join(dir, spec.cwd ?? ""), env: commandEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const append = (d: Buffer) => {
      output += d.toString("utf8");
      if (output.length > KEEP_OUTPUT * 2) output = output.slice(-KEEP_OUTPUT);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const onAbort = () => kill();
    opts.signal?.addEventListener("abort", onAbort);
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      const tail = output.length > KEEP_OUTPUT ? output.slice(-KEEP_OUTPUT) : output;
      resolve({
        name: spec.name,
        command: spec.display ?? spec.command,
        ok: exitCode === 0 && !timedOut,
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        outputTail: (timedOut ? `${tail}\n… killed after ${Math.round(timeoutMs / 60000)} min (timeout)` : tail).trimEnd(),
      });
    };
    child.on("error", (err) => {
      output += `\n${err.message}`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

/** Short tail for prompts / storage. */
export function tail(text: string, max: number): string {
  if (text.length <= max) return text;
  return "… (output truncated)\n" + text.slice(-max);
}
