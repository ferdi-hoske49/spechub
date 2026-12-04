import "server-only";
import os from "node:os";
import path from "node:path";
import type { CanUseTool, HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { dataDir } from "@/lib/paths";
import { workspacesDir } from "./workspace";

export interface PolicyOptions {
  /** Implementation repositories (the agent may write here). */
  writableRoots: string[];
}

const inside = (p: string, root: string) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Locations that hold SpecHub's or the user's credentials – never readable, never writable. */
function protectedRoots(): string[] {
  const home = os.homedir();
  return [
    path.resolve(process.cwd()), // SpecHub itself (.env, sources) – workspaces are re-allowed below
    dataDir(),
    path.join(home, ".ssh"),
    path.join(home, ".aws"),
    path.join(home, ".claude"),
    path.join(home, ".config", "gh"),
    path.join(home, ".config", "glab-cli"),
    path.join(home, ".docker", "config.json"),
    path.join(home, ".netrc"),
    path.join(home, ".git-credentials"),
    path.join(home, ".npmrc"),
  ];
}

/** Literal fragments that must not appear in shell commands (credential files, SpecHub secrets, publishing). */
const BASH_DENY: { re: RegExp; reason: string }[] = [
  { re: /\bgit\s+push\b/, reason: "Pushing is done by SpecHub after its own verification – commit locally instead." },
  { re: /\bgit\s+remote\s+(add|set-url|rename)\b/, reason: "Changing git remotes is not allowed." },
  { re: /\bgit\s+config\s+(--global|--system)\b/, reason: "Changing global git configuration is not allowed." },
  { re: /\bgit\s+(filter-branch|replace)\b|\bgit\s+reset\s+--hard\s+\S*(origin|HEAD~\d{2,})/, reason: "Rewriting history is not allowed – make a new commit instead." },
  { re: /(^|[\s;&|(])sudo\s/, reason: "sudo is not available." },
  { re: /\b(npm|pnpm|yarn)\s+publish\b|\bmvn\b.*\bdeploy\b|\bgradle\w*\b.*\bpublish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b/, reason: "Publishing artifacts is not allowed." },
  { re: /\b(gh|glab)\s+(pr|mr|api|release|repo)\b/, reason: "GitHub/GitLab CLIs are not allowed – SpecHub creates branches and merge requests." },
  { re: /secret\.key|spechub\.db|\.git-credentials|\.netrc|\.ssh\/|\.aws\/(credentials|config)|\.claude\/\.?credentials|\.config\/gh\b/, reason: "Access to credential files is not allowed." },
  { re: /\b(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|SPECHUB_SECRET_KEY|AWS_SECRET_ACCESS_KEY|AWS_BEARER_TOKEN_BEDROCK)\b/, reason: "Access to credentials is not allowed." },
  { re: /(^|[\s;&|(])(printenv|env)\s*($|[;&|)])|\bexport\s+-p\b|\bset\s*($|[;&|])/, reason: "Dumping the environment is not allowed." },
  { re: /\brm\s+(-[a-zA-Z]*\s+)*-?[rRf]+[a-zA-Z]*\s+(\/|~|\$HOME)(\s|$|\/\*)/, reason: "Refusing to delete outside the workspace." },
  { re: /\b(curl|wget)\b[^|]*\|\s*(ba|z|da)?sh\b/, reason: "Piping downloaded scripts into a shell is not allowed." },
];

function deny(reason: string): HookJSONOutput {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `SpecHub policy: ${reason}` } };
}

/**
 * PreToolUse hook enforcing SpecHub's policy for implementation runs. Hooks run before permission rules
 * (also those from a repository's .claude/settings.json) and also for subagents.
 * It is a guard rail, not a sandbox – enable the OS sandbox in Settings for untrusted tickets/repositories.
 */
export function createPolicyHook(opts: PolicyOptions): HookCallback {
  const writable = opts.writableRoots.map((r) => path.resolve(r));
  const ws = workspacesDir();
  const prot = protectedRoots();
  const isProtected = (p: string) => !inside(p, ws) && prot.some((r) => inside(p, r));

  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const tool = input.tool_name;
    const args = (input.tool_input ?? {}) as Record<string, unknown>;
    const resolve = (p: unknown) => path.resolve(input.cwd || writable[0] || "/", String(p).replace(/^~(?=\/|$)/, os.homedir()));

    if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool)) {
      const target = resolve(args.file_path ?? args.notebook_path ?? "");
      if (!writable.some((r) => inside(target, r))) return deny(`${tool} is only allowed inside the implementation repositories (${writable.join(", ")}).`);
      if (target.split(path.sep).includes(".git")) return deny("Editing .git internals is not allowed.");
      return {};
    }
    if (["Read", "Glob", "Grep", "LS"].includes(tool)) {
      const p = args.file_path ?? args.path;
      if (p !== undefined && isProtected(resolve(p))) return deny("This location is not readable for the agent.");
      return {};
    }
    if (tool === "Bash") {
      const cmd = String(args.command ?? "");
      for (const rule of BASH_DENY) if (rule.re.test(cmd)) return deny(rule.reason);
      const home = os.homedir();
      if (cmd.includes(path.resolve(process.cwd())) && !cmd.includes(ws)) return deny("SpecHub's own installation is off limits.");
      if (/\.env\b/.test(cmd) && cmd.includes(home) && !cmd.includes(ws)) return deny("Reading environment files outside the workspace is not allowed.");
      return {};
    }
    if (tool === "WebFetch" || tool === "WebSearch") return deny("Web access is disabled for implementation runs.");
    return {};
  };
}

/** Permission callback: the policy hook has already filtered – everything that reaches the permission prompt is allowed. */
export const allowAll: CanUseTool = async (_toolName, input) => ({ behavior: "allow", updatedInput: input });
