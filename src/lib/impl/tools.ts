import "server-only";
import { z } from "zod";
import type { JiraClient } from "@/lib/jira/client";
import { ticketToPromptText } from "@/lib/jira/client";
import type { TicketDetail } from "@/lib/jira/types";
import { getApplyProgress } from "@/lib/openspec/cli";
import type { ToolDef, ToolOutput } from "@/lib/agent/tools/types";
import type { CommandResult } from "./checks";

export interface ImplToolRepo {
  name: string;
  dir: string;
}

export interface ImplToolContext {
  changeId: string;
  ticket: TicketDetail;
  jira: JiraClient;
  repos: ImplToolRepo[];
  /** Runs SpecHub's gate checks in one repository (stage "agent"). */
  runChecks: (repo: ImplToolRepo, only: string[] | undefined, signal?: AbortSignal) => Promise<CommandResult[]>;
}

function tool<S extends z.ZodRawShape>(def: Omit<ToolDef<S>, "execute"> & { execute: (params: z.infer<z.ZodObject<S>>, signal?: AbortSignal) => Promise<ToolOutput> }): ToolDef {
  return def as unknown as ToolDef;
}

export function formatCheckResults(repo: string, results: CommandResult[], outputChars = 4000): string {
  if (!results.length) return `${repo}: no checks configured or detected – run the project's build and tests via Bash.`;
  return results
    .map((r) => {
      const head = `${r.ok ? "✅" : "❌"} ${repo} · ${r.name} (\`${r.command}\`) – ${r.timedOut ? "timed out" : `exit ${r.exitCode}`} in ${Math.round(r.durationMs / 1000)}s`;
      return r.ok ? head : `${head}\n\`\`\`\n${r.outputTail.slice(-outputChars)}\n\`\`\``;
    })
    .join("\n");
}

/** SpecHub tools of the implementation agent (in addition to Claude Code's built-in tools). */
export function createImplTools(ctx: ImplToolContext): ToolDef[] {
  const multi = ctx.repos.length > 1;
  const pick = (name?: string) => {
    if (!name) return null;
    const n = name.trim().toLowerCase();
    const r = ctx.repos.find((x) => x.name.toLowerCase() === n || x.name.split("/").pop()!.toLowerCase() === n || x.dir === name);
    if (!r) throw new Error(`Unknown repository "${name}". Available: ${ctx.repos.map((x) => x.name).join(", ")}`);
    return r;
  };
  const repositorySchema = z.string().describe(`Repository (default: all). One of: ${ctx.repos.map((r) => r.name).join(", ")}.`).optional();
  // Typed as always present; omitted from the schema for single-repository changes.
  const repoParam = (multi ? { repository: repositorySchema } : {}) as { repository: typeof repositorySchema };

  return [
    tool({
      name: "get_jira_issue",
      label: "Read Jira issue",
      description: "Read a Jira issue. Without a key it returns the ticket being implemented; pass a key for parent, linked or related issues.",
      shape: { key: z.string().describe("Issue key, e.g. DEV-17. Omit for the current ticket.").optional() },
      execute: async ({ key }) => {
        const t = !key || key.toUpperCase() === ctx.ticket.key.toUpperCase() ? ctx.ticket : await ctx.jira.getIssue(key);
        return { text: ticketToPromptText(t) };
      },
    }),
    tool({
      name: "run_checks",
      label: "Run checks",
      description:
        "Run SpecHub's verification gate (the configured or detected setup-independent checks such as typecheck, lint, tests, build and OpenSpec validation) – exactly what SpecHub runs after you finish. Returns pass/fail per check and the output tail of failures. Takes a while; use targeted test commands via Bash while iterating.",
      sequential: true,
      shape: {
        ...repoParam,
        only: z.array(z.string()).describe("Run only these check names (e.g. ['test']).").optional(),
      },
      execute: async (params, signal) => {
        const one = pick((params as { repository?: string }).repository);
        const out: string[] = [];
        for (const r of one ? [one] : ctx.repos) out.push(formatCheckResults(r.name, await ctx.runChecks(r, params.only, signal)));
        return { text: out.join("\n\n") };
      },
    }),
    tool({
      name: "task_progress",
      label: "Task progress",
      description: "OpenSpec task progress (ticked checkboxes of tasks.md) per repository, with the list of open tasks.",
      shape: { ...repoParam },
      execute: async (params) => {
        const one = pick((params as { repository?: string }).repository);
        const out: string[] = [];
        for (const r of one ? [one] : ctx.repos) {
          const p = await getApplyProgress(r.dir, ctx.changeId);
          out.push(
            p
              ? `${r.name}: ${p.complete}/${p.total} tasks done${p.pending.length ? `\nOpen:\n${p.pending.map((t) => `- [ ] ${t}`).join("\n")}` : ""}`
              : `${r.name}: no tasks.md found for openspec/changes/${ctx.changeId}.`,
          );
        }
        return { text: out.join("\n\n") };
      },
    }),
  ];
}
