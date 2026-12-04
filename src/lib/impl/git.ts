import "server-only";
import { execFile } from "node:child_process";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Environment for git commands SpecHub runs itself (no prompts, no user/global config surprises). */
function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: process.env.SPECHUB_GIT_AUTHOR_NAME ?? "SpecHub",
    GIT_AUTHOR_EMAIL: process.env.SPECHUB_GIT_AUTHOR_EMAIL ?? "spechub@localhost",
    GIT_COMMITTER_NAME: process.env.SPECHUB_GIT_AUTHOR_NAME ?? "SpecHub",
    GIT_COMMITTER_EMAIL: process.env.SPECHUB_GIT_AUTHOR_EMAIL ?? "spechub@localhost",
    LC_ALL: "C",
  };
}

export function git(cwd: string, args: string[], opts: { allowFail?: boolean; maxBuffer?: number } = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env: gitEnv(), maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? Number((err as { code: number }).code) : 1) : 0;
      const res = { code, stdout: String(stdout), stderr: String(stderr) };
      if (code !== 0 && !opts.allowFail) {
        reject(new Error(`git ${args[0]} failed (exit ${code}): ${(res.stderr || res.stdout).trim().slice(0, 1000)}`));
      } else resolve(res);
    });
  });
}

/** Binary-safe `git show <rev>:<path>`. */
export function gitShowBuffer(cwd: string, rev: string, filePath: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", ["show", `${rev}:${filePath}`], { cwd, env: gitEnv(), encoding: "buffer", maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git show ${rev}:${filePath} failed: ${String(stderr).slice(0, 500)}`));
      else resolve(stdout as Buffer);
    });
  });
}
