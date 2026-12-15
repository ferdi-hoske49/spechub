# SpecHub – PoC v0.1

**Jira ticket or GitHub issue → repository-aware OpenSpec change → GitHub/GitLab feature branch → implementation with Claude Code (in your own terminal) → PR/MR → merge.**

SpecHub loads the tickets of a Jira board or the issues of a GitHub Project, has a [Pi](https://github.com/badlogic/pi-mono) agent analyze the ticket and the codebase, and turns them into an [OpenSpec](https://github.com/Fission-AI/OpenSpec) change (`proposal.md`, spec deltas, `design.md`, `tasks.md`). The specs are validated with the OpenSpec CLI, can be refined in natural language and are published with one click as a single commit on a feature branch. In projects with several repositories, every affected repository gets its own change and branch. You do the implementation with **Claude Code in your terminal**: SpecHub checks out the feature branch in your local clone, hands you the ready-made prompt and shows tasks (checked off), commits and changed files live.

```
Configure → Explore → Select → Generate Specs → Refine → Create Branch(es) → Implement (Claude Code locally) → Review → PR/MR → Merge
```

Also: **Reviews** – your own open PRs/MRs and review requests (GitHub + GitLab) in one place, a Claude review agent per PR/MR, driven by a **skill**, with inline comments, an executive summary and a rating (1–10).

## Quick start

```bash
npm install                 # also generates the Prisma client
cp .env.example .env        # optional: set LLM/AWS defaults
npm run dev                 # applies the migrations and starts http://localhost:3000
```

Then configure the connections to Jira, GitHub and/or GitLab and the LLM under **Settings** (each with "Test connection") and create a project under **Settings → Projects**: **one ticket source (Jira board *or* GitHub Project) + one or more repositories** (GitHub or GitLab, can be mixed, each with a base branch). There are two **workspaces**: **Dev** (work) and **Sihu** (private) – switched at the top right of the header (cookie `spechub-workspace`). Every workspace has **its own settings** (Jira, GitHub/GitLab, LLM, Claude, local folder, review – one row each in `Settings`, Dev = id 1, Sihu = id 2; a new workspace starts empty) and **its own projects**. Pages only ever show data of the active workspace; requests carry `?workspace=`, and for project URLs the project's workspace decides (`src/lib/workspace-context.ts`, also for background runs).

**App structure** – the pages map the stages of a ticket:

| Page | Stage |
|---|---|
| **Overview** (`/`) | Pipeline board: Ticket → Specs → Implement → Review → Pull request → Merged. Every card sits in its current stage (agent running, errors and feedback highlighted) and leads to the matching page. |
| **Specs** (`/specs`) | Generate, refine and validate specs, publish them to the feature branch |
| **Implement** (`/implement`) | Only tickets with published specs: find the local clone, check out the feature branch, copy the **prompt for Claude Code**, task checkboxes, commits, changed files (refreshes every 10 s); below that the specs and the ticket |
| **Review** (`/reviews`) | Review agent on pull/merge requests |

Stage logic of the overview: no change → *Ticket* · specs not published → *Specs* · tasks (`tasks.md`) not all checked off → *Implement* · all tasks done, but no PR/MR yet or only a draft → *Review* · PR/MR open and no longer a draft → *Pull request* (with the status "Waiting for review" / "N open comments" / "Feedback addressed"; with feedback, **Back to Implement** leads to the Implement page, **Merge** opens the PR) · merged → *Merged*. The PR state is loaded live from GitHub/GitLab (cached briefly); the draft status is set there, SpecHub cannot mark a PR as "ready".

**Several repositories per ticket:** A ticket usually has one repository but can have several – each gets its own branch and PR/MR. The ticket only moves on to *Pull request* once **every** repository has an open, non-draft PR (or a merged one), and moves to *Merged* automatically (Jira → Done) as soon as **all** PRs are merged. The card lists every PR separately (including open comments) with its own merge link.

**Moving manually:** Every card has a menu at the top right ("Move to…") – also for tickets without a repository (e.g. ADRs). Jira follows along (Ticket → To Do, Implement → In Progress, Review/Pull request → Review, Merged → Done; *Specs* has no Jira status). The manual stage holds until the automatically determined stage changes (pipeline or Jira status); "Back to automatic" lifts it right away. The same menu ("Stage: …") is in the header of every ticket page; for tickets without specs it also offers "No code ticket (e.g. ADR)…".

**Archive:** Tickets that have been in *Merged* for more than 7 days (last change or manual move to Merged) are hidden; "Show archived (n)" below the *Merged* column shows them again.

**Review requests:** Pull/merge requests by others where you are a reviewer (repositories of the workspace's projects) appear as blue "To review" cards in the *Review* column.

**Ticket status (Jira / GitHub Project):** Tickets **without** a SpecHub change are placed by their Jira status (To Do / Ready → *Ticket*, In Progress → *Implement*, Review → *Review*, Done → *Merged*, max. 10). Tickets **with** a change follow the pipeline, and SpecHub writes back (Settings → *Ticket status*, can be turned off, status names configurable; for GitHub Projects the "Status" field is set – "In progress" = "In Progress", "Todo" = "To Do" –, a closed issue that is moved back manually is reopened, and a PR without further repositories closes the issue via `Closes owner/repo#n`): specs published → *In Progress* · all tasks done or PR open → *Review* · merged → *Done*. Each stage is set once per ticket (`SpecChange.jiraSynced`) – manual changes in Jira stay until the next stage, and a ticket that is already further along is not pulled back by the first sync. Errors (e.g. no matching transition, expired session) show up on the card and are retried after 5 minutes or at the next stage.

### Demo without credentials (mock services)

```bash
npm run mock    # Jira :4010, GitHub :4011, scripted LLM :4012, GitLab :4013, scripted Claude :4014
```

Settings: Jira `http://localhost:4010` (any email/token), GitHub API URL `http://localhost:4011` (any token), LLM provider `openai-compatible`, base URL `http://localhost:4012/v1`, model `mock-spec-agent`. GitLab URL `http://localhost:4013` (any token). Project: board `DEV Scrum Board`, repositories GitHub `acme/shop` (backend), optionally GitHub `acme/shop-web` (frontend) and/or GitLab `acme/platform/shop-api` (already contains an importable change for DEV-150). DEV-142 and DEV-150 are assigned to the current user ("Only mine"). The mock GitHub keeps branches in memory only. The Jira/GitHub mocks can also be combined with a real LLM (e.g. Bedrock).

Implementation against the mocks: Claude authentication "Anthropic API key" (any key), Claude base URL `http://localhost:4014`. Since the mock repositories have no real dependencies, set *Setup* = `true` and *Checks* = `test: node --test` in the project's repository settings. The mock drives the real Claude Code binary: write code + a test, check off tasks, commit, `run_checks`.

Reviews against the mocks: the same Claude settings; under **Reviews** you get GitLab `acme/platform/shop-api` !1 (review request, contains an SQL injection) and !2 (own MR) as well as GitHub `acme/shop` #1 (review request) and #2 (own PR). The scripted reviewer reads the diff, tries once to read `~/.ssh` (rejected by the policy), adds comments and submits a summary + rating.

## Configuration

| Area | Notes |
| --- | --- |
| **Jira** | Cloud: email + API token (Basic). Server/Data Center: personal access token (Bearer). Acceptance criteria are detected from a field "Acceptance Criteria"/"Akzeptanzkriterien" or set via a custom field ID. Only the ticket status is written back (see *Ticket status*). |
| **GitHub** | Fine-grained PAT with *Contents: Read & write* on the target repository. GitHub Enterprise via "API URL". Base branch defaults to `main`. For GitHub Projects as ticket source, additionally access to Projects: classic PAT with scope `project` (`read:project` is enough without status sync) or the Projects permission. |
| **Ticket source** | Per project (Settings → Projects → *Tickets*): **Jira board** or **GitHub Project** (v2, user or org project; "Load projects" or paste the project URL). With GitHub, the project's issues (and draft issues) are the tickets: key `<REPO>-<number>` (repository name upper-cased, other characters → `_`, e.g. `SHOP_WEB-3`), drafts `DRAFT-<item id>`. An iteration field groups like sprints (current → upcoming → "No iteration" → completed), otherwise "Board" + status "Backlog". Acceptance criteria = the section "## Acceptance criteria"/"Akzeptanzkriterien" of the issue description; iteration → sprint, milestone, labels, comments, parent/sub-issues and closing PRs go into the agent context. "Only mine" = assigned to the token's account. New projects in the Sihu workspace start with GitHub. |
| **Agent engine** | **Pi agent** (default) or **Claude Agent SDK** – switchable under Settings → "Spec agent" (or `SPECHUB_AGENT_ENGINE`). Tools, prompts and validation are identical for both engines. |
| **LLM (Pi)** | Default **Amazon Bedrock** (`eu.anthropic.claude-sonnet-4-6`, `eu-central-1`). All Pi providers (Anthropic, OpenAI, Azure, OpenRouter, …) and any OpenAI-compatible endpoint can be selected. |
| **Claude Agent SDK** | Anthropic API key **or** Claude OAuth token (Team/Enterprise account), model defaults to `claude-opus-5-5`, optional base URL for an LLM gateway. |
| **Code review** | Settings → "Code review": model + thinking level (default `claude-opus-5-5` / `high`), default skill (`code-review`), additional skill directories. Uses the Claude Agent SDK credentials. |
| **Local repositories** | Settings → "Local repositories": folder with your clones (per workspace, e.g. Dev = work folder, Sihu = side project). SpecHub finds a repository's clone by its Git remote (SSH or HTTPS), reads branch, commits and files with `git` and checks out the feature branch (fetching with the configured token, never with uncommitted changes). In Docker the folder has to be mounted: `SPECHUB_REPOS_DIR` (default `~/dev`) and optionally a second folder `SPECHUB_EXTRA_REPOS_DIR` (e.g. `~/sihu`) are mounted at the same path. |

### Amazon Bedrock

Authentication via one of the following:

1. **Bedrock API key** in the settings (stored encrypted) or `AWS_BEARER_TOKEN_BEDROCK`.
2. **AWS profile / SSO**: profile name in the settings or `AWS_PROFILE` (run `aws sso login --profile …` first).
3. **IAM credentials / role**: `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, ECS/EKS/EC2 roles – the standard AWS credential chain.

Region via the settings or `AWS_REGION`. In EU regions, use the `eu.*` inference profiles.

### Claude Agent SDK

The engine starts Claude Code (`@anthropic-ai/claude-agent-sdk`, native binary from the `optionalDependencies`) as a subprocess – fully isolated: no built-in tools (Bash, Read, Write …), no local `~/.claude` settings, hooks, skills or `CLAUDE.md`, no claude.ai connectors, no saved sessions. The agent only sees the SpecHub tools (as the in-process MCP server `mcp__spechub__*`). This applies to spec generation; the review agent uses built-in tools read-only (see [Code reviews](#code-reviews)).

Authentication (Settings → "Authentication"):

1. **Anthropic API key** – a key from the Claude Console of your org workspace (`sk-ant-api…`), fallback `ANTHROPIC_API_KEY`.
2. **Claude OAuth token** – run `claude setup-token` with the Enterprise/Team account and enter the token (`sk-ant-oat…`), fallback `CLAUDE_CODE_OAUTH_TOKEN`. Whether using a subscription account is allowed for your use case is governed by your organization's terms.
3. **Server environment** – the subprocess inherits the environment (e.g. `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` or `CLAUDE_CODE_USE_BEDROCK=1`).

Credentials from the settings take precedence; competing variables are removed for the subprocess (an API key would otherwise override an OAuth token). "Save & test model" shows which credential was actually used. The thinking level is mapped to Claude's `effort` (`off`/`minimal` → `low`).

### Environment variables

See [`.env.example`](.env.example). Important: `SPECHUB_SECRET_KEY` (32 bytes, base64/hex) for token encryption – if unset, `data/secret.key` is generated once.

## Docker

```bash
docker compose up --build    # http://127.0.0.1:3000, data in the volume spechub-data
```

The port is deliberately bound to `127.0.0.1` only. `~/.aws` is mounted into the container for Bedrock profiles/SSO.

> ⚠️ **No authentication in the PoC.** Anyone who can reach the app can access Jira and GitHub through the stored tokens. Run it only locally or behind protected corporate access.

## How it works

### Projects

| | |
| --- | --- |
| **Board** | Tickets are loaded live and grouped by sprint (active, future, backlog, last 5 completed). |
| **Only mine** | Per project (default: on), toggled in the ticket list: only tickets with `assignee = currentUser()` – i.e. the account of the Jira connection. Empty future/completed sprints are then hidden. |
| **Repositories** | 1..n, ordered, each **GitHub** (`owner/repo`) or **GitLab** (`group/subgroup/project`, gitlab.com or self-managed). Per ticket: **"All affected repositories"** (default with several repositories) – the agent creates a separate, self-contained change `openspec/changes/<id>/` in every repository that needs code changes (same change ID, the contract between the repositories under *Impact*), **or** exactly one target repository. The agent reads unaffected repositories as read-only context. |

There is exactly one spec change per project and ticket. Several projects can use the same repository; existing branches are never overwritten, even then.

### Status per ticket

| Status | Action |
| --- | --- |
| No Specs | Choose the target repository, **Create Specs** (plus detection of existing specs/branches in all project repositories, with import) |
| Generating | Live agent log (SSE), Cancel |
| Draft | View specs (Rendered/Source/Diff), **Update Specs**, Validate, **Undo last change**, **Create Branch** |
| Published | Branch links (per repository) + **Implement** view (see below), **Create draft PR/MR** |
| Error | **Retry** |

### Agent

Modular agent: `runtime.ts` orchestrates (snapshots, prompts, validation, persistence) and only talks to the `AgentEngine` interface (`src/lib/agent/engines/types.ts`). Implementations:

| Engine | Package | Notes |
| --- | --- | --- |
| `pi` | `@mariozechner/pi-agent-core` | Many providers, its own context pruning of old tool results |
| `claude-agent-sdk` | `@anthropic-ai/claude-agent-sdk` | Claude Code harness including context management; auth via API key or OAuth token |

Another engine = implement `AgentEngine` and register it in `engines/index.ts`. The tools are engine-neutral (Zod schemas, `tools/types.ts`) and adapted per engine (JSON Schema for Pi, MCP tools for the Claude Agent SDK). Tool set:

| Tool | Purpose |
| --- | --- |
| `get_jira_issue` | Ticket context (including parent/linked tickets) |
| `list_repository_files`, `read_repository_file`, `search_repository` | Read-only snapshot of the base branch (tarball via the GitHub API); in projects with several repositories with an optional `repository` parameter |
| `read_specs` | Draft artifacts or the existing `openspec/specs` of the target repository |
| `write_spec`, `delete_spec` | Artifacts in the draft (DB) – never directly in the repository |
| `validate_specs` | `openspec validate` in a sandbox with the repository's existing specs |

The OpenSpec artifact instructions are fetched at runtime via `openspec instructions` from the change's schema. The default is SpecHub's own schema **`spechub`** (`schemas/spechub/`, see [OpenSpec schema](#openspec-schema-spechub)); only if the repository configures its own schema (≠ `spec-driven`) in `openspec/config.yaml` is that one used. After every run the backend validates again and lets the agent fix errors up to twice. Missing information goes into `design.md` as **Assumptions** / **Open Questions**.

**Refinement** is not a chat: every run gets the ticket, the current specs, the repository context and the new instruction. **Undo** resets all files of a run to their previous state (one level).

### OpenSpec schema `spechub`

`schemas/spechub/` (`schema.yaml` + `templates/`) is OpenSpec's vanilla `spec-driven` schema, adapted to SpecHub:

| Artifact | Adaptation |
| --- | --- |
| `proposal.md` | Sections **Ticket** (Jira key) and **Acceptance Criteria** – every criterion of the ticket points to the scenarios that cover it (review against the ticket) |
| `design.md` | Always created; fixed sections **Human Involvement**, **Assumptions**, **Open Questions** (instead of "ask the user" – the run is not interactive, answers come via refinement) |
| `tasks.md` | **Owner per task**: no tag = coding agent (Claude Code), `- [ ] 1.2 [human] …` = developer (credentials, decisions, external systems, manual/visual checks, rollout). Human tasks state concretely what to do, when it is done and which tasks need them (`– needed by 3.1`). No tasks for branch, push, PR/MR, Jira or archiving – SpecHub handles those. |
| `apply` | Rules for Claude Code (`openspec instructions apply`, e.g. via `/opsx:apply`): check off tasks right away, skip `[human]` tasks and never check them off, stop and report on a dependency, small commits, don't push, don't adapt the specs to the code |

**Installation in the repositories:** OpenSpec resolves a change's schema project-locally (`openspec/schemas/<name>/`). When generating/validating, SpecHub puts the schema into the sandbox; on **Create Branch** it goes into the commit (`openspec/schemas/spechub/**`) if the repository doesn't have it yet or has an older `version` – together with `openspec/config.yaml` (`schema: spechub`, only if missing) and the change's `.openspec.yaml`. This makes `openspec validate`/`instructions apply` and OpenSpec's Claude skills work locally too. Changing the schema = edit the files and bump `version`; the next published ticket updates the copy in the repository. Existing changes with `spec-driven` stay unchanged (tasks without a tag count as agent tasks).

**Visibility:** Specs (draft) show *Open questions* and *Tasks for you* at the top; Implement shows *Your tasks* (can be checked off once the branch is checked out) and marks human tasks with "You"; the overview card carries a violet badge with the number of open human tasks, and if only those are left, the ticket is highlighted as "Agent tasks done – N tasks for you left". The copied Claude Code command contains the `[human]` rule even for repositories with their own schema.

### Implementation (Claude Code in the terminal)

There is no implementation agent in SpecHub – you work with Claude Code in your terminal, SpecHub provides the preparation and the overview:

1. **Find the clone** – SpecHub searches the workspace's local folder (up to 3 levels deep) for Git repositories and matches them to the project's repositories by their remote URL.
2. **Check out the branch** – the view shows per repository whether the feature branch is checked out (otherwise which branch the clone is on, whether there are uncommitted changes, ↑ not pushed / ↓ behind). **Check out branch** fetches the branch (with the token from the settings, not with your SSH keys) and switches to it; a clone with uncommitted changes on another branch is left alone. The clone's Git hooks don't run.
3. **Prompt** – **Copy prompt** copies just the prompt (like **Copy fix prompt** for reviews) to paste into Claude Code on the checked-out branch; it refers to `openspec/changes/<id>`, `tasks.md` and, with several repositories, to the other ones.
4. **Push & base branch** – **Push** pushes Claude Code's commits (fast-forward only, never force). The conflict check shows whether the branch merges cleanly into the base branch and how many commits the base branch is ahead. If it is ahead and conflict-free, **Merge <base> into branch** merges it (no rebase) into the local branch – in the working tree if the branch is checked out (only without uncommitted changes), otherwise without touching the clone. Push afterwards with **Push**. The merge commit's author is the clone's Git identity, otherwise the token's owner. On conflicts: copy the prompt for Claude Code.
5. **Progress** – tasks from `tasks.md` with checkboxes and a progress bar (live from the working tree while the branch is checked out, otherwise from the pushed branch), commits since the base branch (local, unpushed ones marked) and changed files with +/− (uncommitted ones marked).
6. **PR/MR** – **Create draft PR/MR** creates a draft per repository with the ticket link, Why/What from `proposal.md` and the task status. You push yourself (`git push`).

### Code reviews

Page **Reviews** (`/reviews`, `src/lib/review/`):

| | |
| --- | --- |
| **Inbox** | Open PRs/MRs of all connected providers, grouped into **"Waiting for my review"** (GitHub `review-requested:@me`, GitLab `reviewer_id` = token user) and **"Created by me"**. Badge with the status/rating of the latest review. |
| **Review agent** | Per PR/MR: choose a skill, **Assign review agent**. Claude gets a read-only workspace (merge base as commit `review-base`, head as `HEAD`; diff = `git diff review-base...HEAD`) and the skill in the system prompt (the skill's additional files sit next to it). Live log, Cancel, any number of reviews per PR/MR (history). |
| **Skills** | Folders with a `SKILL.md` (frontmatter `name`/`description`). Lookup order: configured directories → `~/.claude/skills` → bundled `skills/` (`code-review`). Output always goes through the SpecHub tools – a skill's output instructions (e.g. "write `code-review.md`") are overridden. |
| **Comments** | `add_review_comment` on file + line (new or old side, optionally a range) with severity (*blocker, major, minor, nit, question, praise*), rationale and an optional code suggestion. Lines outside the diff are rejected. |
| **Follow-up** | If there is already a finished review, you choose **Follow-up review** (default) or **Independent review**. The follow-up gets the findings of the last review with their status (published / draft / *discarded* = rejected by you, not repeated), the **replies on GitHub/GitLab** to the published comments and the rest of the discussion. The last reviewed head is in the workspace as `review-previous` (`git diff review-previous HEAD` = changes since the last review). Per old finding: `assess_previous_finding` → *resolved*, *open*, *explained* (the author's reasoning is convincing) or *obsolete*; `submit_review` only once all of them are assessed. Open, published findings are not commented again but carried over into the next follow-up. Summary with the rating history (e.g. 3/10 → 8/10) and the status of every old finding. |
| **Result** | `submit_review`: executive summary, **rating 1–10**, verdict (*Approve, Approve with comments, Changes requested, Needs human review*) + rationale. "Approve" is not possible with open blockers/majors/questions. |
| **Publishing** | Comments are **drafts**: view them in the diff, edit, discard and **add your own** (hover over the line number → "+", severity/title/text; without the "AI-generated" footer, badge "You"), then post them one by one or all at once with **Send review** (plus the summary as a comment) to GitHub/GitLab – optionally automatically after the run. Inline via `pulls.createReviewComment` or GitLab discussions with a diff position (including suggestion blocks); if the provider rejects a position, the comment is posted as a regular comment with file/line. GitLab multi-line comments attach to the last line. |
| **Reviewed → author → re-review** | Once you have sent comments on someone **else's** PR/MR or **approved** it, it moves on the board from *Review* to *Pull request* ("Waiting for author" / "Approved"). When the author pushes new commits, it comes back to *Review* as "Updated – review again" (start a follow-up review, only the new changes). In the detail view: **Approve** and **Merge** (with confirmation; the head must still be the one you saw). Merge method on GitHub: merge commit, otherwise squash, otherwise rebase – depending on the repository settings. |
| **Findings to the fix agent** | **Copy fix prompt (N)** copies the open, non-discarded findings (by severity, with file:line, rationale and suggestion) as a ready-made prompt for Claude Code on the PR's branch. Discarding in the diff affects the prompt directly. |
| **Fix locally** | Only for your own open PRs/MRs, and only while the fix prompt contains something (findings or open comments) or local commits are not pushed yet: check out the source branch in the local clone, paste the fix prompt into Claude Code there, push the commits, conflict check and **Merge <target> into branch**. Has nothing to do with the review agent, which runs in its own read-only workspace. |

**Security** (`src/lib/review/policy.ts`): The MR code is untrusted and is **never executed**. Read-only working tree, no Write/Edit tools, Bash only with an allowlist of reading commands (`git log/diff/show/blame`, `grep`, `rg`, `find`, `cat`, `sed -n`, …) without redirections, no paths outside the workspace, no web. The repository's hooks, `CLAUDE.md`/settings/skills **are not loaded**; tokens are removed from the environment. Prompt injection in the description/code is only countered by instructions – check the results before publishing. The workspace is deleted after the run.

Token permissions: GitHub additionally *Pull requests: Read & write* (comments) – the search via `@me` works with any PAT. GitLab scope `api`, or fine-grained the review permissions from the list below – important: **Merge Request** Read additionally under *User* (the PR/MR list uses the global endpoint `/merge_requests`) and **User** Read (own user ID for "Waiting for my review").

### GitHub & GitLab

All Git operations go through a small provider abstraction (`src/lib/scm/`): GitHub via Octokit, GitLab via REST API v4. The snapshot, the detection of existing specs/branches and the publish rules are provider-independent.

| | GitHub | GitLab |
| --- | --- | --- |
| Token | Fine-grained PAT (resource owner = org, Contents R/W) or classic PAT `repo` | Classic PAT / group / project access token with scope `api` **or** fine-grained PAT (see below), each with at least the Developer role |
| Snapshot | Tarball API | `repository/archive.tar.gz` |
| Publish | Tree + commit, then create the ref (atomic) | Create the branch at the base commit (atomic, fails if it exists), then **one** commit via the Commits API (create/update per file); on failure the empty branch is deleted again |
| Draft PR/MR | `pulls.create` with `draft: true` | Merge request with title prefix `Draft:` |
| Branch link | `…/tree/<branch>` | `…/-/tree/<branch>` |

**GitLab fine-grained PAT** (GitLab ≥ 19.2) – minimal permissions:

- *Group and project* (select the group/projects of the repositories): **Project** Read, **Member** Read, **Repository** Read, **Branch** Read/Create/Delete, **Commit** Create
- *User*: **User** Read (connection test, permission check, reviewer filter), **Project** Read (project list in the editor)
- For **reviews** additionally – *Group and project*: **Merge Request** Read + Create (Create = inline comments in the diff), **Work Item** Create (summary/general comments); *User*: **Merge Request** Read (lists "Created by me" / "Waiting for my review")

### Publishing

Deterministic backend code: validate (per repository) → in every repository with specs, branch `feature/<KEY>-<slug>` off the base branch → one commit `docs(spec): add OpenSpec for <KEY>` with `openspec/changes/<change-id>/**` (plus `openspec/config.yaml` if the repository doesn't have one). Existing branches are detected and never overwritten. If one repository fails, the successful branches are kept and "Create Branches" can be run again. For push and PRs the token additionally needs *Pull requests: Read & write* (GitHub) or merge request permissions (GitLab).

## Project structure

```
src/
├── app/                  # Next.js App Router: Overview (/), Specs, Implement, Reviews, Settings (connections + projects), API routes (/api/**, tickets under /api/projects/[id]/…)
├── components/           # ticket-sidebar, ticket-details, reviews, implementation, spec-viewer, spec-refinement, agent-activity, projects, settings
└── lib/
    ├── jira/             # REST client, wiki → Markdown, status sync (sync.ts, for all ticket sources)
    ├── tickets/          # Ticket source per project: tracker.ts (Jira | GitHub), github.ts (GitHub Projects v2 via GraphQL)
    ├── scm/              # GitHub (Octokit) & GitLab (REST v4) providers, snapshot, detection, publish
    ├── agent/            # runtime.ts, engines/ (pi, claude-agent-sdk), tools/, prompts/, events.ts (SSE registry)
    ├── openspec/         # CLI wrapper: sandbox, validation, instructions
    ├── specs/            # Lifecycle service, artifacts + undo, repositories per change
    ├── local/            # Local clones: discovery, checkout, commits/files, tasks (tasks.md)
    ├── impl/             # Leftovers of the former implementation stage that the review agent reuses (git, policy, checks, workspace)
    ├── review/           # Code reviews: service, runtime, workspace, policy, tools, skills, publish, diff
    ├── projects.ts       # Projects (ticket source + repositories)
    └── db/               # Prisma (SQLite, better-sqlite3 adapter)
prisma/schema.prisma      # Settings, Project, ProjectRepository, SpecChange, ChangeRepo, SpecArtifact, AgentRun, CodeReview, ReviewComment
skills/code-review/       # Bundled default skill for reviews
schemas/spechub/          # SpecHub's OpenSpec schema (artifact instructions, templates, apply rules)
scripts/mock-services.mjs # Offline mocks for demo & E2E
```

## Deliberately not included

SSO, multi-user, roles, a review workflow inside SpecHub (reviews happen in the draft PR/MR), Jira write-back beyond the status (comments, fields), a job queue, RAG – see the PoC specification. Running agent runs (specs, reviews) live in the Node process; a restart marks them as interrupted.
