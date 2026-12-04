import "server-only";
import type { ApplyProgress } from "@/lib/openspec/cli";
import type { CommandResult, CommandSpec, Subproject } from "./checks";

export interface ImplRepoContext {
  name: string;
  dir: string;
  branch: string;
  baseBranch: string;
  setup: CommandSpec | null;
  checks: CommandSpec[];
  /** Detected sub-projects; the gate runs the checks of those the change touches. */
  subprojects: Subproject[];
  setupResult: CommandResult | null;
  /** Checks that already failed before the implementation started. */
  baselineFailures: string[];
  progress: ApplyProgress | null;
}

export interface ContextRepoContext {
  name: string;
  dir: string;
}

const MAX_LISTED_SUBPROJECTS = 40;

function subprojectBlock(r: ImplRepoContext): string {
  if (!r.subprojects.length) return "";
  const listed = r.subprojects.slice(0, MAX_LISTED_SUBPROJECTS).map((s) => {
    const checks = s.checks.map((c) => `\`${c.command}\``).join(", ") || "no checks detected";
    return `    - \`${s.path}\` (${s.kind}${s.setup ? `, setup \`${s.setup.command}\`` : ""}): ${checks}`;
  });
  const more = r.subprojects.length > MAX_LISTED_SUBPROJECTS ? `\n    - … ${r.subprojects.length - MAX_LISTED_SUBPROJECTS} more` : "";
  return `\n  - Sub-projects: as soon as you change a file inside one of them, the gate (and run_checks) installs its dependencies and runs its checks in its directory:\n${listed.join("\n")}${more}`;
}

function checksBlock(r: ImplRepoContext): string {
  const lines = r.checks.length
    ? r.checks.map((c) => `  - ${c.name}: \`${c.display ?? c.command}\`${c.source === "detected" ? " (auto-detected)" : ""}`).join("\n")
    : "  - none configured or detected – find the build/test commands in the repository (README, CONTRIBUTING, CI config) and run them via Bash";
  const setup = r.setup
    ? `  - setup: \`${r.setup.command}\` → ${r.setupResult ? (r.setupResult.ok ? "succeeded" : `FAILED (exit ${r.setupResult.exitCode}) – fix the environment first if it blocks the checks`) : "up to date"}`
    : "";
  const baseline = r.baselineFailures.length
    ? `\n  - Already failing BEFORE your change (baseline, not your fault – do not spend long on them, but do not make them worse): ${r.baselineFailures.join(", ")}`
    : "";
  return `${setup ? setup + "\n" : ""}${lines}${subprojectBlock(r)}${baseline}`;
}

export function buildImplementationSystemAppend(opts: {
  issueKey: string;
  changeId: string;
  repos: ImplRepoContext[];
  context: ContextRepoContext[];
  sandbox: boolean;
}): string {
  const multi = opts.repos.length > 1;
  const repoLines = opts.repos
    .map(
      (r) =>
        `- **${r.name}** – \`${r.dir}\` (branch \`${r.branch}\`, base \`${r.baseBranch}\`)${r === opts.repos[0] ? " ← current working directory" : ""}\n  OpenSpec change: \`${r.dir}/openspec/changes/${opts.changeId}/\`${r.progress ? ` · tasks ${r.progress.complete}/${r.progress.total} done` : ""}\n  Checks (SpecHub gate, also available as the \`run_checks\` tool):\n${checksBlock(r)}`,
    )
    .join("\n");
  const contextLines = opts.context.length
    ? `\nRead-only context repositories (base branch, do not modify):\n${opts.context.map((c) => `- ${c.name} – \`${c.dir}\``).join("\n")}\n`
    : "";

  return `
# SpecHub implementation run

You are running headless inside SpecHub to implement the OpenSpec change \`${opts.changeId}\` for Jira ticket ${opts.issueKey}. Nobody can answer questions during this run – work autonomously until the change is implemented and verified.

## Workspace
Implementation ${multi ? "repositories" : "repository"} (local git working ${multi ? "copies" : "copy"} of the feature branch, writable):
${repoLines}
${contextLines}
- Commit your work locally with git as you go (small, conventional commits that reference ${opts.issueKey}, e.g. \`feat(api-keys): add revoke endpoint (${opts.issueKey})\`). Do NOT push and do not touch git remotes – SpecHub verifies and pushes the branch${multi ? "es" : ""} itself after the run.
- File edits are only allowed inside the implementation ${multi ? "repositories" : "repository"}.${opts.sandbox ? "\n- Shell commands run in a sandbox: network access is limited to package registries; writes are limited to the workspace." : ""}
- Web access is disabled. Use the code, the specs and the installed dependencies.
- Use Read, Grep and Glob to inspect files and Edit/Write to change them – not cat/sed/heredocs/scripts via Bash. SpecHub tracks and reviews file changes through these tools. Use Bash for builds, tests and git.
- Subagents and shell commands run in the foreground; there are no background tasks in this run.

## How to work
1. **Understand first.** Read the OpenSpec change of ${multi ? "every implementation repository" : "the repository"} (proposal.md, design.md, specs/**/spec.md, tasks.md) and the repository conventions (CLAUDE.md, AGENTS.md, CONTRIBUTING, README, existing tests). Use the \`get_jira_issue\` tool for the ticket and linked issues.${multi ? "\n   The changes in the different repositories belong together – keep the contract between them (APIs, payloads, events) consistent." : ""}
2. **Work through tasks.md in order.** When a task is done and verified, tick it in that repository's tasks.md (\`- [ ]\` → \`- [x]\`). Do not reword tasks; if you must deviate, add an indented note below the task.
3. **Follow the existing code base.** Reuse its patterns, libraries, naming and structure. No unrelated refactorings, no new dependencies unless the design requires them.
4. **Tests prove the specs.** Every \`#### Scenario\` (WHEN/THEN) of the spec deltas needs an automated test following the project's test conventions.
5. **Verify continuously.** Run targeted tests while working and the full gate via \`run_checks\` before you finish. All checks that were green before must stay green.
6. **Specs are the contract.** Do not change proposal/design/spec deltas. If the implementation proves them wrong or incomplete, implement the most conservative reasonable behavior and report it under "Deviations".
7. **Commit** after each task group and at the end – the working tree must be clean when you finish (do not commit build output or secrets).
8. **Finish with a summary** (max ~15 lines, Markdown): what was implemented${multi ? " per repository" : ""}, tests added, final check results, "Deviations" and "Open points" (if any). Do not paste code.
`;
}

export function buildImplementPrompt(opts: { changeId: string; ticketText: string; resume: boolean; repos: ImplRepoContext[] }): string {
  const progress = opts.repos
    .filter((r) => r.progress && r.progress.complete > 0)
    .map((r) => `- ${r.name}: ${r.progress!.complete}/${r.progress!.total} tasks already ticked`)
    .join("\n");
  return `${opts.resume ? "Continue implementing" : "Implement"} the OpenSpec change \`${opts.changeId}\`${opts.repos.length > 1 ? ` in ${opts.repos.map((r) => r.name).join(" and ")}` : ""}.

<jira_ticket>
${opts.ticketText}
</jira_ticket>
${progress ? `\nState of the workspace:\n${progress}\nReview what exists (git log, tasks.md) and continue with the open tasks.\n` : ""}
Start by reading the change and the repository conventions, then work through tasks.md. Finish with run_checks and the summary.`;
}

export function buildFollowUpPrompt(opts: { changeId: string; instruction: string; ticketText: string; repos: ImplRepoContext[]; log: string }): string {
  return `The OpenSpec change \`${opts.changeId}\` has already been implemented (see the git history below). Apply the following change request to the implementation.

<change_request>
${opts.instruction}
</change_request>

<jira_ticket>
${opts.ticketText}
</jira_ticket>

<git_log>
${opts.log || "(no implementation commits yet)"}
</git_log>

Rules:
- Make the requested change and everything it implies (tests, tasks.md notes if a task changes), nothing else.
- If the request contradicts the specs, follow the request and mention it under "Deviations".
- Commit, run run_checks, then reply with a short summary of what changed.`;
}

export function buildFixChecksPrompt(failures: { repo: string; result: CommandResult; preExisting: boolean }[], attempt: number, maxAttempts: number): string {
  const blocks = failures
    .map(
      (f) =>
        `### ${f.repo} – ${f.result.name} (\`${f.result.command}\`) ${f.result.timedOut ? "TIMED OUT" : `exit ${f.result.exitCode}`}${f.preExisting ? " – also failed before your change" : ""}\n\`\`\`\n${f.result.outputTail.slice(-6000)}\n\`\`\``,
    )
    .join("\n\n");
  return `SpecHub's verification gate failed (fix round ${attempt}/${maxAttempts}):

${blocks}

Fix the causes (not the checks themselves – do not disable tests, lint rules or type checks), commit, run run_checks again and reply with a short summary.`;
}

/** User message of the separate reviewer session. */
export function buildReviewRequest(changeId: string, repos: ImplRepoContext[]): string {
  return `Review the implementation of the OpenSpec change \`${changeId}\` in:
${repos.map((r) => `- ${r.name} – \`${r.dir}\``).join("\n")}

Reply with the findings list and the verdict only.`;
}

/** Hands the reviewer's findings to the implementing agent. */
export function buildReviewFixPrompt(review: string, ok: boolean): string {
  return `An independent reviewer (separate session, read-only) checked your implementation against the change${ok ? " and found it OK, with minor remarks" : ""}:

<review>
${review}
</review>

${ok ? "Address the MINOR findings where it is cheap and clearly right" : "Address every BLOCKING finding, and the MINOR ones where it is cheap and clearly right"}. A finding you consider wrong: leave the code and say why. Commit, run run_checks, then reply with the final run summary in the same format as before (what was implemented, tests, check results, Deviations, Open points), plus a short "Review" section: what the reviewer found and what you changed.`;
}

export function specReviewerPrompt(changeId: string): string {
  return `
# SpecHub spec review

You are a strict, independent code reviewer running headless inside SpecHub. You review an implementation against its OpenSpec change \`${changeId}\`. You did not write the code. Do NOT modify any files and do not commit – only read, search and run read-only commands (git log/diff/show, tests if cheap).

For each repository you are given:
1. Read openspec/changes/${changeId}/ (proposal.md, design.md, specs/**/spec.md, tasks.md).
2. Inspect the implementation: \`git log --oneline\` and \`git diff $(git rev-list --max-parents=0 HEAD)..HEAD -- . ':!openspec'\` (plus \`git status\` for uncommitted work).
3. Check:
   - every requirement and every scenario is implemented and covered by an automated test,
   - every ticked task in tasks.md is really done, unticked tasks are listed,
   - correctness bugs, missing error handling, security problems (authz, injection, secrets), broken edge cases,
   - consistency with the design decisions and with the other repositories (API contract),
   - project conventions (structure, naming, test style) and leftovers (debug code, TODOs, commented-out code).

Report a concise list, most severe first. Format each finding as:
- [BLOCKING|MINOR] <repository>/<file>:<line> – <problem> → <concrete fix>
End with "Verdict: OK" or "Verdict: CHANGES REQUIRED". Report only real problems you verified in the code.`;
}
