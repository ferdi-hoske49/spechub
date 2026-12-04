# SpecHub – PoC v0.1

**Jira-Ticket → repository-aware OpenSpec Change → GitHub/GitLab Feature Branch → Implementierung mit Claude Code → Draft PR/MR.**

SpecHub lädt Tickets eines Jira-Boards, lässt einen [Pi](https://github.com/badlogic/pi-mono)-Agenten Ticket und Codebase analysieren und daraus einen [OpenSpec](https://github.com/Fission-AI/OpenSpec)-Change (`proposal.md`, Spec-Deltas, `design.md`, `tasks.md`) erzeugen. Die Specs werden mit der OpenSpec CLI validiert, können per natürlicher Sprache überarbeitet werden und landen per Klick als einzelner Commit in einem Feature Branch. Bei Projekten mit mehreren Repositories bekommt jedes betroffene Repository seinen eigenen Change und Branch. Anschließend implementiert **Claude Code** (über das Claude Agent SDK) den Change in lokalen Workspaces, lässt Build, Lint und Tests laufen, pusht die Commits und öffnet auf Wunsch Draft-PRs/MRs.

```
Configure → Explore → Select → Generate Specs → Refine → Create Branch(es) → Implement → Verify → Push → Draft PR/MR
```

## Schnellstart

```bash
npm install                 # generiert auch den Prisma Client
cp .env.example .env        # optional: LLM-/AWS-Defaults setzen
npm run dev                 # wendet Migrationen an und startet http://localhost:3000
```

Dann unter **Settings** die Verbindungen zu Jira, GitHub und/oder GitLab sowie dem LLM konfigurieren (jeweils mit „Test connection“) und unter **Projects** ein Projekt anlegen: **ein Jira-Board + ein oder mehrere Repositories** (GitHub oder GitLab, mischbar, je mit Base Branch). Im Workspace wird das Projekt oben in der Ticket-Liste gewechselt.

### Demo ohne Zugangsdaten (Mock-Services)

```bash
npm run mock    # Jira :4010, GitHub :4011, scripted LLM :4012, GitLab :4013, scripted Claude :4014
```

Settings: Jira `http://localhost:4010` (beliebige E-Mail/Token), GitHub API URL `http://localhost:4011` (beliebiger Token), LLM-Provider `openai-compatible`, Base URL `http://localhost:4012/v1`, Model `mock-spec-agent`. GitLab URL `http://localhost:4013` (beliebiger Token). Projekt: Board `DEV Scrum Board`, Repositories GitHub `acme/shop` (Backend), optional GitHub `acme/shop-web` (Frontend) und/oder GitLab `acme/platform/shop-api` (enthält bereits einen importierbaren Change für DEV-150). DEV-142 und DEV-150 sind dem aktuellen Benutzer zugewiesen („Only mine“). Der Mock-GitHub hält Branches nur im Speicher. Jira/GitHub-Mocks lassen sich auch mit echtem LLM (z. B. Bedrock) kombinieren.

Implementierung gegen die Mocks: Claude-Authentifizierung „Anthropic API key“ (beliebiger Key), Claude Base URL `http://localhost:4014`. Da die Mock-Repos keine echten Dependencies haben, in den Repository-Einstellungen des Projekts *Setup* = `true` und *Checks* = `test: node --test` eintragen. Der Mock steuert das echte Claude-Code-Binary: Code + Test schreiben, Tasks abhaken, committen, `run_checks`.

## Konfiguration

| Bereich | Hinweise |
| --- | --- |
| **Jira** | Cloud: E-Mail + API-Token (Basic). Server/Data Center: Personal Access Token (Bearer). Akzeptanzkriterien werden aus einem Feld „Acceptance Criteria“/„Akzeptanzkriterien“ erkannt oder über eine Custom-Field-ID gesetzt. Nur lesend – kein Write-back. |
| **GitHub** | Fine-grained PAT mit *Contents: Read & write* auf dem Ziel-Repo. GitHub Enterprise über „API URL“. Base Branch default `main`. |
| **Agent-Engine** | **Pi agent** (Default) oder **Claude Agent SDK** – umschaltbar unter Settings → „Spec agent“ (oder `SPECHUB_AGENT_ENGINE`). Tools, Prompts und Validierung sind für beide Engines identisch. |
| **LLM (Pi)** | Default **Amazon Bedrock** (`eu.anthropic.claude-sonnet-4-6`, `eu-central-1`). Alle Pi-Provider (Anthropic, OpenAI, Azure, OpenRouter, …) sowie beliebige OpenAI-kompatible Endpunkte sind wählbar. |
| **Claude Agent SDK** | Anthropic-API-Key **oder** Claude-OAuth-Token (Team/Enterprise-Account), Modell default `claude-opus-5-5`, optional Base URL für ein LLM-Gateway. |
| **Implementierung** | Läuft immer mit dem Claude Agent SDK und dessen Credentials (unabhängig von der Spec-Engine). Settings → „Implementation“: eigenes Modell + Thinking-Level (Default `claude-sonnet-5-5` / `medium`; die Specs laufen getrennt davon, Default `claude-opus-5-5` / `high`), Max Turns (Default 400), Budget pro Lauf (USD), unabhängiges Spec-Review, Auto-Push, optionale OS-Sandbox mit Domain-Allowlist. Pro Repository im Projekt: Setup- und Check-Kommandos (sonst automatisch erkannt). |

### Amazon Bedrock

Authentifizierung über eine der folgenden Varianten:

1. **Bedrock API Key** in den Settings (wird verschlüsselt gespeichert) oder `AWS_BEARER_TOKEN_BEDROCK`.
2. **AWS-Profil / SSO**: Profilname in den Settings oder `AWS_PROFILE` (vorher `aws sso login --profile …`).
3. **IAM-Credentials / Rolle**: `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, ECS-/EKS-/EC2-Rollen – Standard-AWS-Credential-Chain.

Region über die Settings oder `AWS_REGION`. In EU-Regionen die `eu.*`-Inference-Profile verwenden.

### Claude Agent SDK

Die Engine startet Claude Code (`@anthropic-ai/claude-agent-sdk`, native Binary aus den `optionalDependencies`) als Subprozess – vollständig isoliert: keine eingebauten Tools (Bash, Read, Write …), keine lokalen `~/.claude`-Settings, Hooks, Skills oder `CLAUDE.md`, keine claude.ai-Connectors, keine gespeicherten Sessions. Der Agent sieht nur die SpecHub-Tools (als In-Process-MCP-Server `mcp__spechub__*`). Das gilt für die Spec-Generierung; die [Implementierung](#implementierung) nutzt bewusst die eingebauten Tools und die Projekt-Konfiguration des Repositories.

Authentifizierung (Settings → „Authentication“):

1. **Anthropic API key** – Key aus der Claude Console eures Org-Workspaces (`sk-ant-api…`), Fallback `ANTHROPIC_API_KEY`.
2. **Claude OAuth token** – mit dem Enterprise-/Team-Account `claude setup-token` ausführen und den Token (`sk-ant-oat…`) eintragen, Fallback `CLAUDE_CODE_OAUTH_TOKEN`. Ob die Nutzung über ein Abo-Konto für euren Einsatz zulässig ist, regeln die Bedingungen eurer Organisation.
3. **Server environment** – der Subprozess erbt die Umgebung (z. B. `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` oder `CLAUDE_CODE_USE_BEDROCK=1`).

Credentials aus den Settings haben Vorrang; konkurrierende Variablen werden für den Subprozess entfernt (ein API-Key würde sonst ein OAuth-Token übersteuern). „Save & test model“ zeigt an, welche Credential tatsächlich verwendet wurde. Das Thinking-Level wird auf Claudes `effort` abgebildet (`off`/`minimal` → `low`).

### Umgebungsvariablen

Siehe [`.env.example`](.env.example). Wichtig: `SPECHUB_SECRET_KEY` (32 Byte, base64/hex) für die Token-Verschlüsselung – ohne Angabe wird einmalig `data/secret.key` erzeugt.

## Docker

```bash
docker compose up --build    # http://127.0.0.1:3000, Daten im Volume spechub-data
```

Der Port ist bewusst nur an `127.0.0.1` gebunden. `~/.aws` wird für Bedrock-Profile/SSO in den Container gemountet.

> ⚠️ **Keine Authentifizierung im PoC.** Wer die App erreicht, kann über die hinterlegten Tokens auf Jira und GitHub zugreifen. Nur lokal oder hinter einem geschützten Unternehmenszugang betreiben.

## Funktionsweise

### Projekte

| | |
| --- | --- |
| **Board** | Tickets werden live geladen und nach Sprints gruppiert (aktiv, zukünftig, Backlog, letzte 5 abgeschlossene). |
| **Only mine** | Pro Projekt (Default: an), im Workspace umschaltbar: nur Tickets mit `assignee = currentUser()` – also dem Account der Jira-Verbindung. Leere zukünftige/abgeschlossene Sprints werden dann ausgeblendet. |
| **Repositories** | 1..n, sortiert, je **GitHub** (`owner/repo`) oder **GitLab** (`group/subgroup/project`, gitlab.com oder self-managed). Pro Ticket: **„All affected repositories“** (Default bei mehreren Repos) – der Agent legt in jedem Repository, das Code-Änderungen braucht, einen eigenen, in sich vollständigen Change `openspec/changes/<id>/` an (gleiche Change-ID, Vertrag zwischen den Repos unter *Impact*), **oder** genau ein Ziel-Repository. Nicht betroffene Repositories liest der Agent als read-only Kontext. Optional pro Repository: **Setup-Kommando** (z. B. `npm ci`) und **Check-Kommandos** (`name: kommando`, eins pro Zeile) für die Implementierung. |

Pro Projekt und Ticket gibt es genau einen Spec-Change. Mehrere Projekte können dasselbe Repository nutzen; existierende Branches werden auch dann nie überschrieben.

### Status pro Ticket

| Status | Aktion |
| --- | --- |
| No Specs | Ziel-Repository wählen, **Create Specs** (plus Erkennung bereits vorhandener Specs/Branches in allen Projekt-Repos mit Import) |
| Generating | Live-Agent-Log (SSE), Cancel |
| Draft | Specs ansehen (Rendered/Source/Diff), **Update Specs**, Validate, **Undo last change**, **Create Branch** |
| Published | Branch-Links (pro Repo) + **Implementation**-Stage: **Implement** / **Continue**, Live-Log, Tasks-Fortschritt, Checks (mit Baseline), Commits, geänderte Dateien mit Diff, **Push**, **Create draft PR/MR**, Follow-up-Änderungen, Workspace zurücksetzen |
| Error | **Retry** |

### Agent

Modularer Agent: `runtime.ts` orchestriert (Snapshots, Prompts, Validierung, Persistenz) und spricht nur das Interface `AgentEngine` (`src/lib/agent/engines/types.ts`) an. Implementierungen:

| Engine | Paket | Hinweise |
| --- | --- | --- |
| `pi` | `@mariozechner/pi-agent-core` | Viele Provider, eigenes Context-Pruning alter Tool-Ergebnisse |
| `claude-agent-sdk` | `@anthropic-ai/claude-agent-sdk` | Claude-Code-Harness inkl. Kontext-Management; Auth per API-Key oder OAuth-Token |

Eine weitere Engine = `AgentEngine` implementieren und in `engines/index.ts` registrieren. Die Tools sind engine-neutral (Zod-Schemas, `tools/types.ts`) und werden pro Engine adaptiert (JSON Schema für Pi, MCP-Tools für das Claude Agent SDK). Tool-Set:

| Tool | Zweck |
| --- | --- |
| `get_jira_issue` | Ticket-Kontext (auch Parent/verlinkte Tickets) |
| `list_repository_files`, `read_repository_file`, `search_repository` | Read-only Snapshot des Base Branch (Tarball via GitHub API); bei Projekten mit mehreren Repos mit optionalem Parameter `repository` |
| `read_specs` | Draft-Artefakte bzw. bestehende `openspec/specs` des Ziel-Repos |
| `write_spec`, `delete_spec` | Artefakte im Draft (DB) – nie direkt im Repo |
| `validate_specs` | `openspec validate` in einer Sandbox mit den bestehenden Repo-Specs |

Die OpenSpec-Artefakt-Instruktionen werden zur Laufzeit per `openspec instructions` aus dem Schema des Repos geholt. Nach jedem Lauf validiert das Backend erneut und lässt den Agenten bei Fehlern bis zu zweimal nachbessern. Fehlende Informationen landen als **Assumptions** / **Open Questions** in `design.md`.

**Refinement** ist kein Chat: Jeder Lauf erhält Ticket, aktuelle Specs, Repo-Kontext und die neue Anweisung. **Undo** setzt alle Dateien eines Laufs auf den vorherigen Stand zurück (einstufig).

### Implementierung

Stage nach „Create Branch“. Ablauf eines Laufs (`src/lib/impl/runtime.ts`), deterministisch orchestriert:

1. **Workspaces** – pro Repository mit Feature Branch ein lokaler Git-Workspace unter `data/workspaces/<change>/<repo>` (Tarball des Branch-Heads + `git init`; kein `git clone`, kein Token auf der Platte). Weitere Projekt-Repos liegen read-only als Kontext daneben. Gibt es neue Remote-Commits und keine lokale Arbeit, wird der Workspace synchronisiert; bei lokaler Arbeit *und* bewegtem Remote bricht der Lauf ab (kein Überschreiben).
2. **Setup** (Dependencies installieren) – läuft nur, wenn sich Kommando oder Lockfiles geändert haben.
3. **Baseline** – die Checks laufen einmal vor der Änderung. Was schon vorher rot war, blockiert später nicht (wird aber angezeigt).
4. **Claude Code** implementiert: `claude_code`-Systemprompt + SpecHub-Anweisungen, eingebaute Tools (Bash, Read, Write, Edit, Grep, Glob, TodoWrite, Agent), die `CLAUDE.md`/`AGENTS.md`/`.claude/settings.json`/Skills **des Repositories**, plus SpecHub-Tools `run_checks`, `task_progress`, `get_jira_issue`. Der Agent arbeitet `tasks.md` ab, hakt Tasks ab, schreibt Tests zu jedem Scenario und committet lokal.
5. **Gate** – SpecHub führt die Checks selbst aus (konfiguriert oder erkannt: npm/pnpm/yarn/bun-Scripts `typecheck`/`lint`/`test`/`build`, Maven `verify`, Gradle `check`, Go, Cargo, Python/ruff/mypy/pytest, Makefile) plus `openspec validate`. Neue Fehler gehen bis zu 3× an den Agenten zurück.
6. **Review** – optional prüft ein unabhängiger `spec-reviewer`-Subagent (read-only) die Umsetzung gegen Specs und Szenarien; blockierende Findings werden behoben (danach erneut Gate).
7. **Abschluss** – Rest committen, Tasks/Diff/Checks speichern, bei grünem Gate **pushen**. Status: *Implemented*, *Needs attention* (Checks rot, Tasks offen, Push fehlgeschlagen) oder *Failed*.

**Push** spielt jeden lokalen Commit einzeln über die GitHub-Git-Data-API bzw. die GitLab-Commits-API auf den Feature Branch (nur Fast-Forward – hat jemand anderes gepusht, wird abgebrochen). **Draft PR/MR** pro Repository mit Ticket-Link, Why/What aus `proposal.md`, Checks und Task-Stand. **Follow-up**: Änderungswunsch in natürlicher Sprache, Claude arbeitet im selben Workspace weiter.

**Sicherheit** (PreToolUse-Hook, `src/lib/impl/policy.ts`): Schreiben nur in den Implementierungs-Workspaces (nie in `.git`), kein Lesen von SpecHub-Daten, `~/.ssh`, `~/.aws`, `~/.claude`, `.netrc`, npm-/gh-/glab-Credentials; Bash ohne `git push`/Remote-/Config-Änderungen, `sudo`, Publish, `gh`/`glab`, Env-Dumps, `curl | sh`; kein WebFetch/WebSearch. Tokens (SCM, Jira, SpecHub-Key) werden aus der Umgebung von Agent und Checks entfernt. Optional die **OS-Sandbox** von Claude Code (Seatbelt/bubblewrap): Schreiben nur im Workspace, Netzwerk nur zu Paket-Registries + eigener Allowlist. Der Hook ist eine Leitplanke, keine Sicherheitsgrenze – Repository-Code (Build-Skripte, Tests) läuft mit den Rechten des SpecHub-Prozesses. Für geteilte Server: Sandbox aktivieren bzw. SpecHub in einem eigenen Container/VM betreiben.

Voraussetzungen auf dem Server: `git` und die Toolchains der Repositories (Node, JDK, Go, …); für die Sandbox unter Linux `bubblewrap` und `socat`.

### GitHub & GitLab

Alle Git-Operationen laufen über eine kleine Provider-Abstraktion (`src/lib/scm/`): GitHub via Octokit, GitLab via REST API v4. Snapshot, Erkennung bestehender Specs/Branches und die Publish-Regeln sind provider-unabhängig.

| | GitHub | GitLab |
| --- | --- | --- |
| Token | Fine-grained PAT (Resource owner = Org, Contents R/W) oder classic PAT `repo` | Classic PAT / Group / Project Access Token mit Scope `api` **oder** Fine-grained PAT (s. u.), jeweils mind. Rolle Developer |
| Snapshot | Tarball-API | `repository/archive.tar.gz` |
| Publish | Tree + Commit, dann Ref anlegen (atomar) | Branch am Base-Commit anlegen (atomar, schlägt fehl wenn vorhanden), dann **ein** Commit über die Commits-API (create/update je Datei); bei Fehler wird der leere Branch wieder gelöscht |
| Push (Implementierung) | Blobs + Tree + Commit, Ref-Update mit `force: false` | Commits-API (create/update/delete, base64) nach Head-Prüfung |
| Draft PR/MR | `pulls.create` mit `draft: true` | Merge Request mit Titel-Präfix `Draft:` |
| Branch-Link | `…/tree/<branch>` | `…/-/tree/<branch>` |

**GitLab Fine-grained PAT** (GitLab ≥ 19.2) – minimale Berechtigungen:

- *Group and project* (Gruppe/Projekte der Repos auswählen): **Project** Read, **Member** Read, **Repository** Read, **Branch** Read/Create/Delete, **Commit** Create
- *User*: **User** Read (Verbindungstest, Rechteprüfung), **Project** Read (Projektliste im Editor)

### Publishing

Deterministischer Backend-Code: validieren (pro Repository) → in jedem Repository mit Specs Branch `feature/<KEY>-<slug>` vom Base Branch → ein Commit `docs(spec): add OpenSpec for <KEY>` mit `openspec/changes/<change-id>/**` (plus `openspec/config.yaml`, falls im Repo nicht vorhanden). Existierende Branches werden erkannt und nie überschrieben. Scheitert ein Repository, bleiben die erfolgreichen Branches erhalten und „Create Branches“ kann erneut ausgeführt werden. Für Push und PRs braucht der Token zusätzlich *Pull requests: Read & write* (GitHub) bzw. Merge-Request-Rechte (GitLab).

## Projektstruktur

```
src/
├── app/                  # Next.js App Router: Workspace (/), Projects, Settings, API-Routen (/api/**, Tickets unter /api/projects/[id]/…)
├── components/           # ticket-sidebar, ticket-details, implementation, spec-viewer, spec-refinement, agent-activity, projects, settings
└── lib/
    ├── jira/             # REST-Client, Wiki→Markdown
    ├── scm/              # GitHub (Octokit) & GitLab (REST v4) Provider, Snapshot, Erkennung, Publish
    ├── agent/            # runtime.ts, engines/ (pi, claude-agent-sdk), tools/, prompts/, events.ts (SSE-Registry)
    ├── openspec/         # CLI-Wrapper: Sandbox, Validierung, Instruktionen
    ├── specs/            # Lifecycle-Service, Artefakte + Undo, Repositories pro Change
    ├── impl/             # Implementierung: runtime, workspace (Git, Push), checks, policy, prompts, tools
    ├── projects.ts       # Projekte (Board + Repositories)
    └── db/               # Prisma (SQLite, better-sqlite3 Adapter)
prisma/schema.prisma      # Settings, Project, ProjectRepository, SpecChange, ChangeRepo, SpecArtifact, AgentRun
scripts/mock-services.mjs # Offline-Mocks für Demo & E2E
```

## Bewusst nicht enthalten

SSO, Multi-User, Rollen, Review-Workflow in SpecHub (Reviews laufen im Draft PR/MR), Jira Write-back, Job-Queue, RAG, Container-Isolation pro Lauf (Checks laufen auf dem SpecHub-Host bzw. in der optionalen Claude-Code-Sandbox) – siehe PoC-Spezifikation. Laufende Agent-Runs leben im Node-Prozess; ein Neustart markiert sie als unterbrochen (Retry bzw. „Continue“ möglich, der Workspace bleibt erhalten).
