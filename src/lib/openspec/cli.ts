import "server-only";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { sandboxDir } from "@/lib/paths";
import { changeMeta, changeSchemaFor, defaultOpenspecConfig, installSchemaInto, SPECHUB_SCHEMA } from "./schema";

export interface ValidationIssue {
  level: "ERROR" | "WARNING" | "INFO" | string;
  path: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  ranAt: string;
  raw?: string;
}

export interface ArtifactInstruction {
  artifactId: string;
  outputPath: string;
  description?: string;
  instruction: string;
  template: string;
  dependencies: string[];
}

export function openspecBin(): string {
  if (process.env.OPENSPEC_BIN) return process.env.OPENSPEC_BIN;
  return path.join(process.cwd(), "node_modules", "@fission-ai", "openspec", "bin", "openspec.js");
}

export function runOpenspec(args: string[], cwd: string, timeoutMs = 60_000): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = openspecBin();
  const isJs = bin.endsWith(".js");
  return new Promise((resolve) => {
    execFile(
      isJs ? process.execPath : bin,
      isJs ? [bin, ...args] : args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          CI: "1",
          NO_COLOR: "1",
          FORCE_COLOR: "0",
          OPENSPEC_TELEMETRY: "0",
          DO_NOT_TRACK: "1",
          OPENSPEC_NO_UPDATE_CHECK: "1",
        },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? Number((err as { code?: unknown }).code) : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err && !stdout ? err.message : "") });
      },
    );
  });
}

export interface SandboxInput {
  specChangeId: string;
  /** Distinguishes the sandboxes of a multi-repository change (e.g. the repository key). */
  repoKey?: string;
  changeId: string;
  artifacts: { filePath: string; content: string }[];
  /** Extracted repository snapshot – its openspec/ directory (specs, config, schemas) is copied. */
  repoDir?: string | null;
}

/**
 * Materializes an isolated OpenSpec project:
 *   <sandbox>/openspec/{config.yaml, specs/**, changes/<changeId>/**}
 * The repository's existing main specs are included so that MODIFIED deltas validate against them.
 * SpecHub's bundled schema is installed into the sandbox (unless the repository has an equal or newer copy), and a change
 * without .openspec.yaml uses it – or the repository's own custom schema (see changeSchemaFor).
 */
export async function materializeSandbox(input: SandboxInput): Promise<string> {
  const root = path.join(sandboxDir(), input.specChangeId, input.repoKey ? input.repoKey.replace(/[^A-Za-z0-9_.-]+/g, "__") : "_");
  await fs.rm(root, { recursive: true, force: true });
  const osDir = path.join(root, "openspec");
  const repoOpenspec = input.repoDir ? path.join(input.repoDir, "openspec") : null;

  if (repoOpenspec && fsSync.existsSync(repoOpenspec)) {
    await fs.cp(repoOpenspec, osDir, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(repoOpenspec, src);
        // Skip in-flight changes from the repo except archive (keeps sandbox small and avoids clashes).
        if (rel.startsWith(`changes${path.sep}`) && !rel.startsWith(`changes${path.sep}archive`)) return false;
        return true;
      },
    });
  }
  await fs.mkdir(path.join(osDir, "specs"), { recursive: true });
  await fs.mkdir(path.join(osDir, "changes", "archive"), { recursive: true });
  const configFile = ["config.yaml", "config.yml"].map((f) => path.join(osDir, f)).find((f) => fsSync.existsSync(f));
  const config = configFile ? await fs.readFile(configFile, "utf8") : null;
  if (config === null) await fs.writeFile(path.join(osDir, "config.yaml"), defaultOpenspecConfig());
  await installSchemaInto(osDir);

  const changeDir = path.join(osDir, "changes", input.changeId);
  await fs.mkdir(changeDir, { recursive: true });
  for (const a of input.artifacts) {
    const target = path.resolve(changeDir, a.filePath);
    if (!target.startsWith(changeDir + path.sep)) continue;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, a.content);
  }
  if (!input.artifacts.some((a) => a.filePath === ".openspec.yaml")) {
    await fs.writeFile(path.join(changeDir, ".openspec.yaml"), changeMeta(changeSchemaFor(config)));
  }
  return root;
}

export async function validateInSandbox(sandbox: string, changeId: string): Promise<ValidationResult> {
  const res = await runOpenspec(["validate", changeId, "--type", "change", "--json", "--no-interactive"], sandbox);
  const ranAt = new Date().toISOString();
  try {
    const json = JSON.parse(extractJson(res.stdout));
    const item = (json.items ?? [])[0];
    if (!item) return { valid: false, ranAt, issues: [{ level: "ERROR", path: "", message: "OpenSpec returned no validation result." }] };
    return {
      valid: !!item.valid,
      ranAt,
      issues: (item.issues ?? []).map((i: ValidationIssue) => ({ level: i.level, path: i.path, message: i.message })),
    };
  } catch {
    return {
      valid: false,
      ranAt,
      raw: res.stdout + res.stderr,
      issues: [{ level: "ERROR", path: "", message: `OpenSpec CLI failed (exit ${res.code}): ${(res.stderr || res.stdout).slice(0, 2000)}` }],
    };
  }
}

/** Collects the artifact instructions for the schema the change uses (schema-aware via the CLI). */
export async function getArtifactInstructions(sandbox: string, changeId: string): Promise<{ schemaName: string; instructions: ArtifactInstruction[] }> {
  const status = await runOpenspec(["status", "--change", changeId, "--json"], sandbox);
  let artifactIds: string[] = ["proposal", "specs", "design", "tasks"];
  let schemaName = SPECHUB_SCHEMA;
  try {
    const json = JSON.parse(extractJson(status.stdout));
    if (json.artifactPaths) artifactIds = Object.keys(json.artifactPaths);
    if (typeof json.schemaName === "string") schemaName = json.schemaName;
  } catch {
    /* fall back to defaults */
  }
  const result: ArtifactInstruction[] = [];
  for (const id of artifactIds) {
    const res = await runOpenspec(["instructions", id, "--change", changeId, "--json"], sandbox);
    try {
      const j = JSON.parse(extractJson(res.stdout));
      result.push({
        artifactId: j.artifactId ?? id,
        outputPath: j.outputPath ?? "",
        description: j.description,
        instruction: j.instruction ?? "",
        template: j.template ?? "",
        dependencies: (j.dependencies ?? []).map((d: unknown) => (typeof d === "string" ? d : ((d as { id?: string }).id ?? ""))),
      });
    } catch {
      /* skip artifact without instructions */
    }
  }
  return { schemaName, instructions: result };
}

function extractJson(out: string): string {
  const start = out.indexOf("{");
  const end = out.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("no json");
  return out.slice(start, end + 1);
}

export interface ApplyProgress {
  total: number;
  complete: number;
  /** Open tasks (description as written in tasks.md). */
  pending: string[];
}

/**
 * Task progress of a change in a real working copy (`openspec instructions apply`), i.e. the checkboxes of tasks.md.
 * Returns null when the CLI cannot determine it (e.g. the change has no tasks.md).
 */
export async function getApplyProgress(repoDir: string, changeId: string): Promise<ApplyProgress | null> {
  const res = await runOpenspec(["instructions", "apply", "--change", changeId, "--json"], repoDir);
  try {
    const j = JSON.parse(extractJson(res.stdout));
    const tasks: { description?: string; done?: boolean }[] = Array.isArray(j.tasks) ? j.tasks : [];
    return {
      total: Number(j.progress?.total ?? tasks.length),
      complete: Number(j.progress?.complete ?? tasks.filter((t) => t.done).length),
      pending: tasks.filter((t) => !t.done).map((t) => String(t.description ?? "")),
    };
  } catch {
    return null;
  }
}

export async function removeSandbox(specChangeId: string) {
  await fs.rm(path.join(sandboxDir(), specChangeId), { recursive: true, force: true });
}
