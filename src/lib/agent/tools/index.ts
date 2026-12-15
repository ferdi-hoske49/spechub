import "server-only";
import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import type { TicketTracker } from "@/lib/tickets/tracker";
import { ticketToPromptText } from "@/lib/jira/client";
import type { TicketDetail } from "@/lib/jira/types";
import type { RepoWorkspace } from "@/lib/repo/workspace";
import type { ValidationResult } from "@/lib/openspec/cli";
import type { ScmKind } from "@/lib/scm/types";
import { deleteArtifact, listArtifacts, normalizeArtifactPath, writeArtifact, type ArtifactAction } from "@/lib/specs/artifacts";
import type { ToolDef, ToolOutput } from "./types";

export type { ToolDef, ToolOutput } from "./types";

export interface ToolRepo {
  /** Full path, e.g. owner/repo or group/sub/project. */
  name: string;
  /** "<provider>:<fullName>" */
  key: string;
  provider: ScmKind;
  baseBranch: string;
  sha: string;
  workspace: RepoWorkspace;
  /** Specs may be written to this repository (an OpenSpec change per repository). */
  writable: boolean;
  /** Default repository of every tool. */
  primary: boolean;
}

export interface RepoValidation {
  key: string;
  name: string;
  result: ValidationResult;
}

export interface ChangeValidation {
  valid: boolean;
  repos: RepoValidation[];
}

export interface ToolContext {
  specChangeId: string;
  changeId: string;
  runId: string;
  ticket: TicketDetail;
  /** Ticket source of the project (Jira board or GitHub Project). */
  jira: TicketTracker;
  /** First entry = primary repository. */
  repos: ToolRepo[];
  onFile: (repo: ToolRepo, path: string, action: ArtifactAction) => void;
  /** Validates the change in every repository that has artifacts. */
  validate: () => Promise<ChangeValidation>;
}

function text(t: string, details: Record<string, unknown> = {}): ToolOutput {
  return { text: t, details };
}

/** Typed helper: infers the execute() params from the zod shape. */
function tool<S extends z.ZodRawShape>(def: Omit<ToolDef<S>, "execute"> & { execute: (params: z.infer<z.ZodObject<S>>, signal?: AbortSignal) => Promise<ToolOutput> }): ToolDef {
  return def as unknown as ToolDef;
}

export function formatValidation(v: ValidationResult): string {
  if (v.valid && v.issues.length === 0) return "✅ OpenSpec validation passed without issues.";
  const lines = v.issues.map((i) => `- [${i.level}] ${i.path ? i.path + ": " : ""}${i.message}`);
  return `${v.valid ? "✅ Validation passed with warnings" : "❌ Validation FAILED"}:\n${lines.join("\n")}`;
}

export function formatChangeValidation(v: ChangeValidation): string {
  if (!v.repos.length) return "❌ The draft has no artifacts yet – nothing to validate.";
  if (v.repos.length === 1) return formatValidation(v.repos[0].result);
  return v.repos.map((r) => `## ${r.name}\n${formatValidation(r.result)}`).join("\n\n");
}

/** Engine-neutral tool set of the spec agent (adapted to pi / Claude Agent SDK by the engines). */
export function createTools(ctx: ToolContext): ToolDef[] {
  const primary = ctx.repos.find((r) => r.primary) ?? ctx.repos[0];
  const writable = ctx.repos.filter((r) => r.writable);
  const multi = ctx.repos.length > 1;
  const multiWritable = writable.length > 1;
  // Only offered when the project has more than one repository.
  const repositorySchema = z
    .string()
    .describe(`Repository to operate on (default: ${primary.name}). One of: ${ctx.repos.map((r) => r.name).join(", ")}.`)
    .optional();
  const specRepositorySchema = z
    .string()
    .describe(`Repository whose OpenSpec change this artifact belongs to (default: ${primary.name}). One of: ${writable.map((r) => r.name).join(", ")}.`)
    .optional();
  // Typed as always present so tool params stay well-typed; omitted from the schema when there is nothing to choose.
  const repoParam = (multi ? { repository: repositorySchema } : {}) as { repository: typeof repositorySchema };
  const specRepoParam = (multiWritable ? { repository: specRepositorySchema } : {}) as { repository: typeof specRepositorySchema };
  const find = (name: string, list: ToolRepo[]) => {
    const n = name.trim().toLowerCase();
    return list.find((x) => x.name.toLowerCase() === n) ?? list.find((x) => x.name.split("/").pop()!.toLowerCase() === n);
  };
  const pick = (name?: string): ToolRepo => {
    if (!name) return primary;
    const r = find(name, ctx.repos);
    if (!r) throw new Error(`Unknown repository "${name}". Available: ${ctx.repos.map((x) => x.name).join(", ")}`);
    return r;
  };
  const pickWritable = (name?: string): ToolRepo => {
    const r = name ? find(name, ctx.repos) : primary;
    if (!r) throw new Error(`Unknown repository "${name}". Specs can be written to: ${writable.map((x) => x.name).join(", ")}`);
    if (!r.writable) throw new Error(`${r.name} is read-only context for this change. Specs can be written to: ${writable.map((x) => x.name).join(", ")}`);
    return r;
  };
  const role = (r: ToolRepo) => (r.writable ? (multiWritable ? "specs allowed" : "target") : "read-only context");
  const label = (r: ToolRepo, t: string) => (multi ? `${t}\n(repository: ${r.name}, ${role(r)})` : t);
  const repoOf = (params: unknown) => pick((params as { repository?: string }).repository);
  const nameOfKey = (key: string) => ctx.repos.find((r) => r.key === key)?.name ?? key;

  const tools = [
    tool({
      name: "get_jira_issue",
      label: ctx.jira.kind === "github" ? "Read GitHub issue" : "Read Jira issue",
      description:
        ctx.jira.kind === "github"
          ? "Read a GitHub issue (the project's ticket source). Without a key it returns the ticket this change is created for. Use a key (e.g. SHOP-17, or owner/repo#17) to read parent, sub- or related issues for more context."
          : "Read a Jira issue. Without a key it returns the ticket this change is created for. Use a key to read parent, linked or related issues for more context.",
      shape: {
        key: z.string().describe(ctx.jira.kind === "github" ? "Issue key, e.g. SHOP-17 or owner/repo#17. Omit for the current ticket." : "Issue key, e.g. DEV-17. Omit for the current ticket.").optional(),
      },
      execute: async ({ key }) => {
        const t = !key || key.toUpperCase() === ctx.ticket.key.toUpperCase() ? ctx.ticket : await ctx.jira.getIssue(key);
        return text(ticketToPromptText(t), { key: t.key });
      },
    }),

    tool({
      name: "list_repository_files",
      label: "List repository files",
      description:
        "List files and directories of a repository (read-only snapshot of the base branch). Directories end with '/'. Common build/dependency folders are hidden. Use depth to control recursion.",
      shape: {
        ...repoParam,
        path: z.string().describe("Directory relative to the repository root. Default: root.").optional(),
        depth: z.number().int().min(1).max(6).describe("Recursion depth (default 2).").optional(),
        find: z.string().describe("Instead of listing, return all file paths containing this substring (case-insensitive).").optional(),
      },
      execute: async (params) => {
        const { path: p, depth, find } = params;
        const r = repoOf(params);
        if (find) {
          const found = await r.workspace.findPaths(find, 100);
          return text(label(r, found.length ? found.join("\n") : `No paths containing "${find}".`), { count: found.length });
        }
        const { entries, truncated } = await r.workspace.list(p ?? ".", depth ?? 2, 500);
        return text(
          label(r, (entries.length ? entries.join("\n") : "(empty)") + (truncated ? "\n… (truncated – list a subdirectory for more)" : "")),
          { count: entries.length },
        );
      },
    }),

    tool({
      name: "read_repository_file",
      label: "Read repository file",
      description: "Read a text file from a repository. Returns numbered lines. Use offset/limit for large files.",
      shape: {
        ...repoParam,
        path: z.string().describe("File path relative to the repository root."),
        offset: z.number().int().min(1).describe("1-based start line (default 1).").optional(),
        limit: z.number().int().min(1).max(2000).describe("Number of lines (default 400).").optional(),
      },
      execute: async (params) => {
        const { path: p, offset, limit } = params;
        const repo = repoOf(params);
        const r = await repo.workspace.read(p, offset ?? 1, limit ?? 400);
        const footer = r.truncated ? `\n… (file has ${r.totalLines} lines – use offset to read more)` : "";
        return text(label(repo, r.text + footer), { path: p, totalLines: r.totalLines });
      },
    }),

    tool({
      name: "search_repository",
      label: "Search repository",
      description:
        "Search file contents in a repository (like grep). Returns 'path:line: text' matches. Use it to find relevant modules, APIs, types, routes, tests and conventions.",
      shape: {
        ...repoParam,
        query: z.string().describe("Text or regular expression to search for."),
        regex: z.boolean().describe("Interpret query as a JavaScript regular expression (default false).").optional(),
        caseSensitive: z.boolean().optional(),
        path: z.string().describe("Restrict to this directory.").optional(),
        glob: z.string().describe("Restrict to files matching this glob, e.g. **/*.ts or *.{ts,tsx}.").optional(),
        maxResults: z.number().int().min(1).max(300).optional(),
      },
      execute: async (params) => {
        const repo = repoOf(params);
        const r = await repo.workspace.search(params);
        if (!r.matches.length) return text(label(repo, `No matches for "${params.query}" (${r.filesScanned} files scanned).`));
        return text(label(repo, r.matches.join("\n") + (r.truncated ? "\n… (more matches – narrow the search)" : "")), { matches: r.matches.length });
      },
    }),

    tool({
      name: "read_specs",
      label: "Read specs",
      description:
        "Read OpenSpec content. scope='draft' (default) returns the current draft artifacts of this change (all files, or one via path). scope='repository' lists a repository's existing main specs (openspec/specs/**/spec.md) or returns one of them via path (e.g. 'auth/spec.md' or 'auth'). This replaces `openspec list --specs` / `openspec show`." +
        (multi ? " Pass `repository` to choose the repository (draft: only that repository's change)." : ""),
      shape: {
        ...repoParam,
        scope: z.enum(["draft", "repository"]).optional(),
        path: z.string().describe("Artifact path (draft) or capability path (repository).").optional(),
      },
      execute: async (params) => {
        const { scope, path: p } = params;
        const explicit = (params as { repository?: string }).repository;
        if (scope === "repository") {
          const target = repoOf(params);
          const base = "openspec/specs";
          if (!(await target.workspace.exists(base))) return text(label(target, "The repository has no openspec/specs directory yet (no existing capabilities)."));
          if (p) {
            const rel = p.replace(/^openspec\/specs\//, "").replace(/\/spec\.md$/, "");
            const file = path.posix.join(base, rel, "spec.md");
            const abs = target.workspace.resolve(file);
            const content = await fs.readFile(abs, "utf8").catch(() => null);
            if (content === null) throw new Error(`No main spec at ${file} in ${target.name}. Use read_specs(scope='repository') to list capabilities.`);
            return text(label(target, `# ${file}\n\n${content}`));
          }
          const specs: string[] = [];
          for await (const f of target.workspace.walkFiles(base)) if (f.endsWith("/spec.md")) specs.push(f);
          specs.sort();
          if (!specs.length) return text(label(target, "No existing main specs in openspec/specs."));
          const lines: string[] = [];
          for (const f of specs) {
            const content = await fs.readFile(target.workspace.resolve(f), "utf8").catch(() => "");
            const purpose = content.match(/##\s+Purpose\s*\n+([\s\S]*?)(\n##\s|$)/)?.[1]?.trim().split("\n")[0] ?? "";
            const reqs = [...content.matchAll(/^###\s+Requirement:\s*(.+)$/gm)].map((m) => m[1].trim());
            lines.push(`- ${f.replace(/^openspec\/specs\//, "").replace(/\/spec\.md$/, "")}: ${purpose.slice(0, 200)}\n  Requirements: ${reqs.join("; ") || "-"}`);
          }
          return text(label(target, `Existing capabilities (openspec/specs):\n${lines.join("\n")}`), { count: specs.length });
        }
        const only = explicit ? pick(explicit) : null;
        const artifacts = await listArtifacts(ctx.specChangeId, only?.key);
        const header = (key: string) => (multiWritable ? `[${nameOfKey(key)}] ` : "");
        if (p) {
          const norm = normalizeArtifactPath(p);
          const repo = only ?? primary;
          const a = artifacts.find((x) => x.filePath === norm && x.repoKey === repo.key) ?? (only ? undefined : artifacts.find((x) => x.filePath === norm));
          if (!a) throw new Error(`Draft artifact ${norm} does not exist${multiWritable ? ` in ${repo.name}` : ""}. Existing: ${artifacts.map((x) => header(x.repoKey) + x.filePath).join(", ") || "none"}`);
          return text(`=== ${header(a.repoKey)}${a.filePath} ===\n${a.content}`);
        }
        if (!artifacts.length) return text(only ? `The draft has no artifacts in ${only.name} yet.` : "The draft has no artifacts yet.");
        return text(artifacts.map((a) => `=== ${header(a.repoKey)}${a.filePath} ===\n${a.content}`).join("\n\n"), { count: artifacts.length });
      },
    }),

    tool({
      name: "write_spec",
      label: "Write spec artifact",
      description:
        `Create or fully replace one artifact of the draft change openspec/changes/${ctx.changeId}/. Path is relative to the change directory: proposal.md, design.md, tasks.md, specs/<capability-path>/spec.md (or .openspec.yaml). Always pass the COMPLETE file content.` +
        (multiWritable ? " Pass `repository` to write into another repository's change – every affected repository gets its own complete change." : ""),
      sequential: true,
      shape: {
        ...specRepoParam,
        path: z.string().describe("e.g. proposal.md or specs/api-key-management/spec.md"),
        content: z.string().describe("Complete Markdown content of the file."),
      },
      execute: async (params) => {
        const { path: p, content } = params;
        const repo = pickWritable((params as { repository?: string }).repository);
        const norm = normalizeArtifactPath(p);
        if (!content.trim()) throw new Error("Content must not be empty – use delete_spec to remove an artifact.");
        if (norm === ".openspec.yaml" && !/^schema:\s*\S+/m.test(content)) throw new Error(".openspec.yaml must contain a 'schema:' entry.");
        const action = await writeArtifact(ctx.specChangeId, repo.key, ctx.runId, norm, content);
        if (action) ctx.onFile(repo, norm, action);
        const where = multiWritable ? ` in ${repo.name}` : "";
        return text(action ? `${action === "added" ? "Created" : "Updated"} ${norm}${where} (${content.length} chars).` : `${norm}${where} unchanged.`, {
          path: norm,
          action,
        });
      },
    }),

    tool({
      name: "delete_spec",
      label: "Delete spec artifact",
      description: "Delete an artifact from the draft (e.g. when a capability was renamed). Undoable by the user.",
      sequential: true,
      shape: { ...specRepoParam, path: z.string() },
      execute: async (params) => {
        const repo = pickWritable((params as { repository?: string }).repository);
        const norm = normalizeArtifactPath(params.path);
        const ok = await deleteArtifact(ctx.specChangeId, repo.key, ctx.runId, norm);
        if (ok) ctx.onFile(repo, norm, "deleted");
        const where = multiWritable ? ` in ${repo.name}` : "";
        return text(ok ? `Deleted ${norm}${where}.` : `${norm}${where} did not exist.`);
      },
    }),

    tool({
      name: "validate_specs",
      label: "Validate specs",
      description:
        "Run `openspec validate` (OpenSpec CLI) on the current draft change against the repository's existing specs" +
        (multiWritable ? " – in every repository that has artifacts" : "") +
        ". Fix all ERRORs before finishing.",
      sequential: true,
      shape: {},
      execute: async () => {
        const v = await ctx.validate();
        return text(formatChangeValidation(v), { valid: v.valid, repos: v.repos.length });
      },
    }),
  ];
  return tools;
}
