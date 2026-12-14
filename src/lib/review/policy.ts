import "server-only";
import os from "node:os";
import path from "node:path";
import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";

/**
 * PreToolUse policy of review runs. The code under review is untrusted (anyone who can open a merge request controls it),
 * so the reviewer never executes it: no file writes, Bash only with an allowlist of read-only commands, and every path
 * must stay inside the review workspace. It is a guard rail on top of the read-only working tree and the scrubbed
 * environment, not a sandbox – enable the OS sandbox (Settings → Implementation) on shared servers.
 */

const READ_ONLY = new Set([
  "git", "ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "find", "sort", "uniq", "cut", "tr", "nl",
  "sed", "echo", "printf", "pwd", "cd", "diff", "file", "stat", "tree", "jq", "basename", "dirname", "true", "test", "[", "column", "less", "more",
]);

const GIT_READ_ONLY = new Set([
  "log", "diff", "show", "status", "blame", "merge-base", "rev-parse", "ls-files", "ls-tree", "grep", "branch", "show-ref",
  "symbolic-ref", "cat-file", "rev-list", "describe", "shortlog", "name-rev", "diff-tree", "for-each-ref", "tag", "whatchanged", "range-diff",
]);

const SECRETS = /\b(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|SPECHUB_\w+|AWS_\w+|GITHUB_TOKEN|GITLAB_TOKEN|GH_TOKEN)\b|secret\.key|spechub\.db/;

const inside = (p: string, root: string) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

function deny(reason: string): HookJSONOutput {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `SpecHub review policy: ${reason}` } };
}

/** Returns a reason when the shell command is not a read-only command inside the workspace, otherwise null. */
export function checkReviewCommand(command: string, cwd: string, root: string): string | null {
  if (SECRETS.test(command)) return "Access to credentials is not allowed.";
  // Quoted arguments (patterns like 'a|b' or '=>') are not shell syntax: single quotes never expand, double quotes only
  // without command substitution. Harmless redirections next; any other ">" writes a file.
  const cmd = command
    .replace(/'[^']*'/g, "''")
    .replace(/"([^"\\]|\\.)*"/g, (q) => (/\$\(|`/.test(q) ? q : '""'))
    .replace(/\d?>&\d/g, " ")
    .replace(/(&|\d)?>{1,2}\s*\/dev\/null/g, " ");
  if (/>/.test(cmd)) return "Writing files is not allowed in a review (no output redirection).";
  if (/<<|<\(/.test(cmd)) return "Here-documents and process substitution are not allowed in a review.";
  // Variables / forms that expand to paths outside the workspace, which the path check below cannot see.
  if (/\$\{?(HOME|TMPDIR|OLDPWD|USERPROFILE|XDG_\w+)\b|(^|\s)~[A-Za-z0-9_-]/.test(cmd)) return `Only files inside the review workspace (${root}) are accessible.`;

  for (const rawSeg of cmd.split(/&&|\|\||[;|&\n`()]|\$\(/)) {
    const words = rawSeg.trim().split(/\s+/).filter(Boolean);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift(); // VAR=value prefixes
    if (!words.length || words[0] === "$") continue;
    const bin = words[0].replace(/^["']|["']$/g, "");
    if (!READ_ONLY.has(bin)) return `\`${bin}\` is not available in a review – only read-only commands (git log/diff/show/blame, grep, rg, find, cat, ls, …). The code under review must not be executed.`;
    if (bin === "cd" && (words.length === 1 || words[1] === "-")) return `cd needs a directory inside the review workspace (${root}).`;
    if (bin === "git") {
      let i = 1;
      while (i < words.length && words[i].startsWith("-")) {
        if (words[i] === "-c" || words[i].startsWith("--exec-path") || words[i].startsWith("--config-env")) return "git configuration overrides are not allowed.";
        i += words[i] === "-C" ? 2 : 1;
      }
      const sub = words[i];
      if (!sub || !GIT_READ_ONLY.has(sub)) return `\`git ${sub ?? ""}\` is not allowed in a review – read-only git commands only.`;
      if (words.some((w) => /^--output(=|$)|^--ext-diff$|^--textconv$/.test(w))) return "This git option is not allowed in a review.";
      if ((sub === "branch" || sub === "tag") && words.slice(i + 1).some((w) => !w.startsWith("-") || /^-[dDmMcCf]|^--(delete|move|copy|force)/.test(w))) {
        return `Only listing is allowed with \`git ${sub}\`.`;
      }
      if (sub === "symbolic-ref" && words.slice(i + 1).filter((w) => !w.startsWith("-")).length > 1) return "Changing refs is not allowed.";
    }
    if (bin === "find" && words.some((w) => /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fls)$/.test(w))) return "find may only list files in a review.";
    if (bin === "sed" && (words.some((w) => /^-i|^--in-place/.test(w)) || !words.includes("-n"))) return "Use `sed -n '<from>,<to>p' <file>` (or the Read tool) to show line ranges.";
    if (bin === "rg" && words.some((w) => /^--pre(=|$)/.test(w))) return "rg --pre is not allowed.";
  }

  // Every path-like argument must stay inside the review workspace.
  for (const token of command.split(/[\s=]+/)) {
    const t = token.replace(/^["'(]+|["');]+$/g, "");
    if (!t || t === "/dev/null") continue;
    const looksAbsolute = t.startsWith("/") || t.startsWith("~");
    if (!looksAbsolute && !t.split("/").includes("..")) continue;
    const resolved = path.resolve(cwd, t.replace(/^~(?=\/|$)/, os.homedir()));
    if (!inside(resolved, root)) return `Only files inside the review workspace (${root}) are accessible.`;
  }
  return null;
}

export function createReviewPolicyHook(opts: { root: string }): HookCallback {
  const root = path.resolve(opts.root);
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const tool = input.tool_name;
    const args = (input.tool_input ?? {}) as Record<string, unknown>;
    const cwd = input.cwd && inside(path.resolve(input.cwd), root) ? path.resolve(input.cwd) : root;

    if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool)) return deny("A review is read-only – report findings with add_review_comment instead of changing files.");
    if (["Read", "Glob", "Grep", "LS"].includes(tool)) {
      const p = args.file_path ?? args.path;
      if (p === undefined) return {};
      const resolved = path.resolve(cwd, String(p).replace(/^~(?=\/|$)/, os.homedir()));
      return inside(resolved, root) ? {} : deny(`Only files inside the review workspace (${root}) are readable.`);
    }
    if (tool === "Bash") {
      const reason = checkReviewCommand(String(args.command ?? ""), cwd, root);
      return reason ? deny(reason) : {};
    }
    if (tool === "WebFetch" || tool === "WebSearch") return deny("Web access is disabled for reviews.");
    return {};
  };
}
