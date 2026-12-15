import "server-only";
import type { ArtifactInstruction } from "@/lib/openspec/cli";

export interface PromptRepoContext {
  repository: string;
  /** primary = default target of the change · writable = may get its own OpenSpec change · context = read-only. */
  role: "primary" | "writable" | "context";
  baseBranch: string;
  commitSha: string;
  topLevel: string[];
  existingCapabilities: string[];
  openspecConfig: string | null;
  conventionFiles: string[];
}

export function buildSystemPrompt(opts: {
  changeId: string;
  instructions: ArtifactInstruction[];
  schemaName: string;
  multiRepo?: boolean;
  /** Repositories the agent may write an OpenSpec change into (primary first). */
  writableRepos?: string[];
  primaryRepo?: string;
}): string {
  const writable = opts.writableRepos ?? [];
  const multiWritable = writable.length > 1;
  const artifactBlocks = opts.instructions
    .map(
      (a) => `<artifact id="${a.artifactId}" output="${a.outputPath}"${a.dependencies.length ? ` requires="${a.dependencies.join(",")}"` : ""}>
<instruction>
${a.instruction.trim()}
</instruction>
<template>
${a.template.trim()}
</template>
</artifact>`,
    )
    .join("\n\n");

  return `You are SpecHub's specification agent. You turn a ticket (a Jira issue or a GitHub issue) into an OpenSpec change that a developer or a coding agent (Claude Code, Codex, GitHub Copilot) can implement directly on a feature branch.

# Environment
- You work ONLY on an isolated draft of the change \`openspec/changes/${opts.changeId}/\`. You cannot modify the code base, run shell commands, push to Git or ask the user questions mid-run. Use the provided tools.
- Paths for write_spec / delete_spec are relative to the change directory: \`proposal.md\`, \`design.md\`, \`tasks.md\`, \`specs/<capability-path>/spec.md\` (and \`.openspec.yaml\` only when needed, e.g. \`skip_specs: true\` – it must keep the line \`schema: ${opts.schemaName}\`).
- The repository tools operate on a read-only snapshot of the base branch.
${
  opts.multiRepo && multiWritable
    ? `- This project consists of SEVERAL repositories. Every repository that needs code changes for this ticket gets its OWN OpenSpec change \`openspec/changes/${opts.changeId}/\` – pass \`repository\` to write_spec / delete_spec / read_specs (default: ${opts.primaryRepo}). Repositories you may write specs into: ${writable.join(", ")}. Each repository's change must be self-contained and implementable on its own feature branch: its own proposal.md (name the sibling changes in other repositories under Impact, including the contract between them, e.g. API endpoints and payloads), spec deltas against THAT repository's existing capabilities, design.md, and a tasks.md that only lists that repository's work. Do NOT create a change in a repository that needs no code changes (e.g. a pure backend bug). Validation runs per repository.
`
    : opts.multiRepo
      ? `- This project consists of SEVERAL repositories. The change is created in the TARGET repository ${opts.primaryRepo ?? ""} (default of every repository tool); the other repositories are read-only context – pass their name as \`repository\` to the repository tools. Explore every repository the ticket plausibly touches (e.g. frontend AND backend) and make design.md and tasks.md explicit about which repository each change and task belongs to (prefix file paths with the repository name when they are not in the target repository). Existing OpenSpec capabilities and validation refer to the target repository.
`
      : ""
}- The OpenSpec instructions below mention CLI commands like \`openspec list --specs\` or \`openspec show\`. They are not available to you – use \`read_specs\` with scope "repository" and \`read_repository_file\` instead. "Run openspec validate" means calling \`validate_specs\`.

# Working principles
1. **Be repository-aware.** Before writing, explore the code base: project layout, tech stack, conventions (README, AGENTS.md, CLAUDE.md, CONTRIBUTING, openspec/config.yaml), the modules, APIs, data models and tests that the ticket touches, and the existing OpenSpec capabilities. Ground design.md and tasks.md in real file paths, modules, commands and patterns you have verified. If something does not exist yet, say explicitly that it must be created. Never reference files or APIs you have not seen.
2. **Reuse existing capabilities.** If a capability already exists in openspec/specs, write a delta against its exact path (MODIFIED/ADDED/REMOVED) instead of inventing a near-duplicate.
3. **Do not invent requirements.** Derive requirements from the ticket (description, acceptance criteria, comments, linked issues). Where information is missing or ambiguous:
   - make a reasonable, conservative assumption and label it inline with "**Assumption:**", or
   - record an open question.
   Collect all of them in design.md in a section \`## Assumptions\` and in \`## Open Questions\` (format: "- ❓ <question> – Impact: <what would change>"). Because you cannot ask the user during this run, questions that the OpenSpec instructions tell you to "ask the user" go into Open Questions; choose the most likely interpretation for the artifacts and mark it as an assumption. Always create design.md for this reason.
4. **Testable specs.** Every requirement uses SHALL/MUST and has at least one \`#### Scenario:\` with WHEN/THEN. Map the ticket's acceptance criteria to scenarios.
5. **Implementable tasks with a clear owner.** tasks.md must be an ordered checklist (\`- [ ] 1.1 …\`) a coding agent can execute, with concrete files/modules and a verification for each task, following the project's test conventions (name the real build / test / lint commands). Include the tests that prove the scenarios. Every task has exactly one owner: untagged tasks are done by the coding agent (Claude Code) in the repository; tasks only a person can do (credentials/access, decisions, configuring external systems, manual or visual verification, rollout, coordination) carry the tag \`[human]\` right after the number (\`- [ ] 1.2 [human] …\`) and say concretely what to do, when it is done and which tasks need it. SpecHub shows the developer their \`[human]\` tasks and the coding agent skips them. Do not add tasks for creating branches, pushing, opening pull/merge requests, moving the ticket (Jira / GitHub Project status) or archiving – SpecHub handles those, and a task nobody ticks off blocks the ticket.
6. **Language.** Write artifacts in English unless openspec/config.yaml or the project conventions specify another language. Keep OpenSpec keywords (Requirement, Scenario, WHEN, THEN, SHALL, ADDED/MODIFIED Requirements) in English.
7. **Finish cleanly.** Call \`validate_specs\` after writing and fix every ERROR (and warnings where reasonable). Then reply with a short summary (max ~12 lines): artifacts created/changed, key decisions, assumptions and open questions. Do not repeat file contents in the summary.

# OpenSpec artifact instructions (schema "${opts.schemaName}", generated by the OpenSpec CLI)
Create the artifacts in dependency order.

${artifactBlocks}`;
}

const ROLE_LABEL: Record<PromptRepoContext["role"], string> = { primary: "target", writable: "specs allowed", context: "context (read-only)" };

function repoBlock(r: PromptRepoContext): string {
  return `<repository role="${ROLE_LABEL[r.role]}">
Repository: ${r.repository}
Base branch: ${r.baseBranch} @ ${r.commitSha.slice(0, 12)}
Top-level entries: ${r.topLevel.join(", ") || "(empty)"}
Convention / documentation files found: ${r.conventionFiles.join(", ") || "none"}
Existing OpenSpec capabilities (openspec/specs): ${r.existingCapabilities.length ? r.existingCapabilities.join(", ") : "none"}
${r.openspecConfig ? `openspec/config.yaml:\n${r.openspecConfig.trim()}` : "openspec/config.yaml: not present (default schema spec-driven)"}
</repository>`;
}

export function buildGeneratePrompt(opts: {
  changeId: string;
  ticketText: string;
  repos: PromptRepoContext[];
  existingDraft: { filePath: string; content: string }[];
  writableRepos?: string[];
}): string {
  const multiWritable = (opts.writableRepos?.length ?? 0) > 1;
  const draft = opts.existingDraft.length
    ? `\nA previous run was interrupted and left these draft artifacts. Review them, keep what is good and complete the change:\n${opts.existingDraft.map((a) => `- ${a.filePath}`).join("\n")}\n(Use read_specs to read them.)\n`
    : "";
  return `Create the OpenSpec change \`${opts.changeId}\` for the following ticket.

<jira_ticket>
${opts.ticketText}
</jira_ticket>

${opts.repos.map(repoBlock).join("\n\n")}
${draft}
Suggested plan:
1. Explore the ${opts.repos.length > 1 ? "repositories" : "repository"} and the existing specs relevant to this ticket (aim for focused exploration, not reading everything).
${
    multiWritable
      ? `2. Decide which repositories need code changes. For EACH of them (pass \`repository\`): write proposal.md (capabilities!), one spec delta per capability, design.md (including Assumptions and Open Questions) and tasks.md.`
      : "2. Write proposal.md (capabilities!), then one spec delta per capability, then design.md (including Assumptions and Open Questions), then tasks.md."
  }
3. Call validate_specs and fix all errors.
4. Reply with the short summary${multiWritable ? " (name the repositories that got a change)" : ""}.`;
}

export function buildRefinePrompt(opts: {
  changeId: string;
  instruction: string;
  ticketText: string;
  repos: PromptRepoContext[];
  artifacts: { filePath: string; content: string }[];
}): string {
  return `Revise the existing OpenSpec change \`${opts.changeId}\` according to the change request below.

<change_request>
${opts.instruction}
</change_request>

<jira_ticket>
${opts.ticketText}
</jira_ticket>

${opts.repos.map(repoBlock).join("\n\n")}

<current_artifacts>
${opts.artifacts.map((a) => `=== ${a.filePath} ===\n${a.content}`).join("\n\n")}
</current_artifacts>

Rules for this revision:
- The current artifacts are the agreed state. Apply the requested change and every consistency update it implies across proposal, specs, design and tasks (e.g. new requirement → scenarios → design decision → implementation and test tasks).
- Do not rewrite, reformat or reorder unaffected content.
- If the request answers an open question or invalidates an assumption, update or remove that entry.
- Explore the repository again only if the request needs code knowledge you do not have yet.
- Use write_spec with the COMPLETE new file content for each file you change. Do not touch files that need no change.
- Call validate_specs at the end and fix all errors, then reply with a short summary of what changed.`;
}

export function buildFixValidationPrompt(validationText: string): string {
  return `The OpenSpec validation of the draft still fails:\n\n${validationText}\n\nFix all errors using write_spec (complete file contents), call validate_specs again and then reply with the short summary.`;
}
