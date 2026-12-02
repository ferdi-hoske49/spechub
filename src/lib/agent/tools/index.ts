import "server-only";
import path from "node:path";
import fs from "node:fs/promises";
import { Type, type Static, type TSchema } from "@mariozechner/pi-ai";
import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import type { JiraClient } from "@/lib/jira/client";
import { ticketToPromptText } from "@/lib/jira/client";
import type { TicketDetail } from "@/lib/jira/types";
import type { RepoWorkspace } from "@/lib/repo/workspace";
import type { ValidationResult } from "@/lib/openspec/cli";
import { deleteArtifact, listArtifacts, normalizeArtifactPath, writeArtifact, type ArtifactAction } from "@/lib/specs/artifacts";

export interface ToolRepo {
  name: string; // owner/repo
  workspace: RepoWorkspace;
  /** The change is written to (and validated against) the target repository. */
  target: boolean;
}

export interface ToolContext {
  specChangeId: string;
  changeId: string;
  runId: string;
  ticket: TicketDetail;
  jira: JiraClient;
  /** First entry = target repository; further entries are read-only context. */
  repos: ToolRepo[];
  onFile: (path: string, action: ArtifactAction) => void;
  validate: () => Promise<ValidationResult>;
}

function text(t: string, details: Record<string, unknown> = {}): AgentToolResult<Record<string, unknown>> {
  return { content: [{ type: "text", text: t }], details };
}

function tool<P extends TSchema>(def: {
  name: string;
  label: string;
  description: string;
  parameters: P;
  sequential?: boolean;
  execute: (params: Static<P>, signal?: AbortSignal) => Promise<AgentToolResult<Record<string, unknown>>>;
}): AgentTool<P, Record<string, unknown>> {
  return {
    name: def.name,
    label: def.label,
    description: def.description,
    parameters: def.parameters,
    executionMode: def.sequential ? "sequential" : undefined,
    execute: (_id, params, signal) => def.execute(params, signal),
  };
}

export function formatValidation(v: ValidationResult): string {
  if (v.valid && v.issues.length === 0) return "✅ OpenSpec validation passed without issues.";
  const lines = v.issues.map((i) => `- [${i.level}] ${i.path ? i.path + ": " : ""}${i.message}`);
  return `${v.valid ? "✅ Validation passed with warnings" : "❌ Validation FAILED"}:\n${lines.join("\n")}`;
}

export function createTools(ctx: ToolContext): AgentTool<TSchema, Record<string, unknown>>[] {
  const target = ctx.repos.find((r) => r.target) ?? ctx.repos[0];
  const multi = ctx.repos.length > 1;
  // Only offered when the project has more than one repository.
  const repositorySchema = Type.Optional(
    Type.String({ description: `Repository to operate on (default: target ${target.name}). One of: ${ctx.repos.map((r) => r.name).join(", ")}.` }),
  );
  // Typed as always present so tool params stay well-typed; omitted from the schema for single-repo projects.
  const repoParam = (multi ? { repository: repositorySchema } : {}) as { repository: typeof repositorySchema };
  const pick = (name?: string): ToolRepo => {
    if (!name) return target;
    const n = name.trim().toLowerCase();
    const r = ctx.repos.find((x) => x.name.toLowerCase() === n) ?? ctx.repos.find((x) => x.name.split("/")[1].toLowerCase() === n);
    if (!r) throw new Error(`Unknown repository "${name}". Available: ${ctx.repos.map((x) => x.name).join(", ")}`);
    return r;
  };
  const label = (r: ToolRepo, t: string) => (multi ? `${t}\n(repository: ${r.name}${r.target ? ", target" : ", read-only context"})` : t);
  const repoOf = (params: unknown) => pick((params as { repository?: string }).repository);

  const tools = [
    tool({
      name: "get_jira_issue",
      label: "Read Jira issue",
      description:
        "Read a Jira issue. Without a key it returns the ticket this change is created for. Use a key to read parent, linked or related issues for more context.",
      parameters: Type.Object({
        key: Type.Optional(Type.String({ description: "Issue key, e.g. DEV-17. Omit for the current ticket." })),
      }),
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
      parameters: Type.Object({
        ...repoParam,
        path: Type.Optional(Type.String({ description: "Directory relative to the repository root. Default: root." })),
        depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 6, description: "Recursion depth (default 2)." })),
        find: Type.Optional(Type.String({ description: "Instead of listing, return all file paths containing this substring (case-insensitive)." })),
      }),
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
      parameters: Type.Object({
        ...repoParam,
        path: Type.String({ description: "File path relative to the repository root." }),
        offset: Type.Optional(Type.Integer({ minimum: 1, description: "1-based start line (default 1)." })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 2000, description: "Number of lines (default 400)." })),
      }),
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
      parameters: Type.Object({
        ...repoParam,
        query: Type.String({ description: "Text or regular expression to search for." }),
        regex: Type.Optional(Type.Boolean({ description: "Interpret query as a JavaScript regular expression (default false)." })),
        caseSensitive: Type.Optional(Type.Boolean()),
        path: Type.Optional(Type.String({ description: "Restrict to this directory." })),
        glob: Type.Optional(Type.String({ description: "Restrict to files matching this glob, e.g. **/*.ts or *.{ts,tsx}." })),
        maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 300 })),
      }),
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
        "Read OpenSpec content. scope='draft' (default) returns the current draft artifacts of this change (all files, or one via path). scope='repository' lists the (target) repository's existing main specs (openspec/specs/**/spec.md) or returns one of them via path (e.g. 'auth/spec.md' or 'auth'). This replaces `openspec list --specs` / `openspec show`.",
      parameters: Type.Object({
        scope: Type.Optional(Type.Union([Type.Literal("draft"), Type.Literal("repository")])),
        path: Type.Optional(Type.String({ description: "Artifact path (draft) or capability path (repository)." })),
      }),
      execute: async ({ scope, path: p }) => {
        if (scope === "repository") {
          const base = "openspec/specs";
          if (!(await target.workspace.exists(base))) return text("The repository has no openspec/specs directory yet (no existing capabilities).");
          if (p) {
            const rel = p.replace(/^openspec\/specs\//, "").replace(/\/spec\.md$/, "");
            const file = path.posix.join(base, rel, "spec.md");
            const abs = target.workspace.resolve(file);
            const content = await fs.readFile(abs, "utf8").catch(() => null);
            if (content === null) throw new Error(`No main spec at ${file}. Use read_specs(scope='repository') to list capabilities.`);
            return text(`# ${file}\n\n${content}`);
          }
          const specs: string[] = [];
          for await (const f of target.workspace.walkFiles(base)) if (f.endsWith("/spec.md")) specs.push(f);
          specs.sort();
          if (!specs.length) return text("No existing main specs in openspec/specs.");
          const lines: string[] = [];
          for (const f of specs) {
            const content = await fs.readFile(target.workspace.resolve(f), "utf8").catch(() => "");
            const purpose = content.match(/##\s+Purpose\s*\n+([\s\S]*?)(\n##\s|$)/)?.[1]?.trim().split("\n")[0] ?? "";
            const reqs = [...content.matchAll(/^###\s+Requirement:\s*(.+)$/gm)].map((m) => m[1].trim());
            lines.push(`- ${f.replace(/^openspec\/specs\//, "").replace(/\/spec\.md$/, "")}: ${purpose.slice(0, 200)}\n  Requirements: ${reqs.join("; ") || "-"}`);
          }
          return text(`Existing capabilities (openspec/specs):\n${lines.join("\n")}`, { count: specs.length });
        }
        const artifacts = await listArtifacts(ctx.specChangeId);
        if (p) {
          const norm = normalizeArtifactPath(p);
          const a = artifacts.find((x) => x.filePath === norm);
          if (!a) throw new Error(`Draft artifact ${norm} does not exist. Existing: ${artifacts.map((x) => x.filePath).join(", ") || "none"}`);
          return text(`=== ${a.filePath} ===\n${a.content}`);
        }
        if (!artifacts.length) return text("The draft has no artifacts yet.");
        return text(artifacts.map((a) => `=== ${a.filePath} ===\n${a.content}`).join("\n\n"), { count: artifacts.length });
      },
    }),

    tool({
      name: "write_spec",
      label: "Write spec artifact",
      description: `Create or fully replace one artifact of the draft change openspec/changes/${ctx.changeId}/. Path is relative to the change directory: proposal.md, design.md, tasks.md, specs/<capability-path>/spec.md (or .openspec.yaml). Always pass the COMPLETE file content.`,
      sequential: true,
      parameters: Type.Object({
        path: Type.String({ description: "e.g. proposal.md or specs/api-key-management/spec.md" }),
        content: Type.String({ description: "Complete Markdown content of the file." }),
      }),
      execute: async ({ path: p, content }) => {
        const norm = normalizeArtifactPath(p);
        if (!content.trim()) throw new Error("Content must not be empty – use delete_spec to remove an artifact.");
        if (norm === ".openspec.yaml" && !/^schema:\s*\S+/m.test(content)) throw new Error(".openspec.yaml must contain a 'schema:' entry.");
        const action = await writeArtifact(ctx.specChangeId, ctx.runId, norm, content);
        if (action) ctx.onFile(norm, action);
        return text(action ? `${action === "added" ? "Created" : "Updated"} ${norm} (${content.length} chars).` : `${norm} unchanged.`, {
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
      parameters: Type.Object({ path: Type.String() }),
      execute: async ({ path: p }) => {
        const norm = normalizeArtifactPath(p);
        const ok = await deleteArtifact(ctx.specChangeId, ctx.runId, norm);
        if (ok) ctx.onFile(norm, "deleted");
        return text(ok ? `Deleted ${norm}.` : `${norm} did not exist.`);
      },
    }),

    tool({
      name: "validate_specs",
      label: "Validate specs",
      description:
        "Run `openspec validate` (OpenSpec CLI) on the current draft change against the repository's existing specs. Fix all ERRORs before finishing.",
      sequential: true,
      parameters: Type.Object({}),
      execute: async () => {
        const v = await ctx.validate();
        return text(formatValidation(v), { valid: v.valid, issues: v.issues.length });
      },
    }),
  ];
  return tools as unknown as AgentTool<TSchema, Record<string, unknown>>[];
}
