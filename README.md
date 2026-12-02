# SpecHub – PoC v0.1

**Jira-Ticket → repository-aware OpenSpec Change → GitHub/GitLab Feature Branch → Coding Agent.**

SpecHub lädt Tickets eines Jira-Boards, lässt einen [Pi](https://github.com/badlogic/pi-mono)-Agenten Ticket und Codebase analysieren und daraus einen [OpenSpec](https://github.com/Fission-AI/OpenSpec)-Change (`proposal.md`, Spec-Deltas, `design.md`, `tasks.md`) erzeugen. Die Specs werden mit der OpenSpec CLI validiert, können per natürlicher Sprache überarbeitet werden und landen per Klick als einzelner Commit in einem Feature Branch – bereit für Claude Code, Codex oder Copilot.

```
Configure → Explore → Select → Generate Specs → Refine → Create Branch → Handover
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
npm run mock    # Jira :4010, GitHub :4011, scripted LLM :4012, GitLab :4013
```

Settings: Jira `http://localhost:4010` (beliebige E-Mail/Token), GitHub API URL `http://localhost:4011` (beliebiger Token), LLM-Provider `openai-compatible`, Base URL `http://localhost:4012/v1`, Model `mock-spec-agent`. GitLab URL `http://localhost:4013` (beliebiger Token). Projekt: Board `DEV Scrum Board`, Repositories GitHub `acme/shop` (Backend), optional GitHub `acme/shop-web` (Frontend) und/oder GitLab `acme/platform/shop-api` (enthält bereits einen importierbaren Change für DEV-150). DEV-142 und DEV-150 sind dem aktuellen Benutzer zugewiesen („Only mine“). Der Mock-GitHub hält Branches nur im Speicher. Jira/GitHub-Mocks lassen sich auch mit echtem LLM (z. B. Bedrock) kombinieren.

## Konfiguration

| Bereich | Hinweise |
| --- | --- |
| **Jira** | Cloud: E-Mail + API-Token (Basic). Server/Data Center: Personal Access Token (Bearer). Akzeptanzkriterien werden aus einem Feld „Acceptance Criteria“/„Akzeptanzkriterien“ erkannt oder über eine Custom-Field-ID gesetzt. Nur lesend – kein Write-back. |
| **GitHub** | Fine-grained PAT mit *Contents: Read & write* auf dem Ziel-Repo. GitHub Enterprise über „API URL“. Base Branch default `main`. |
| **LLM** | Default **Amazon Bedrock** (`eu.anthropic.claude-sonnet-4-6`, `eu-central-1`). Alle Pi-Provider (Anthropic, OpenAI, Azure, OpenRouter, …) sowie beliebige OpenAI-kompatible Endpunkte sind wählbar. |

### Amazon Bedrock

Authentifizierung über eine der folgenden Varianten:

1. **Bedrock API Key** in den Settings (wird verschlüsselt gespeichert) oder `AWS_BEARER_TOKEN_BEDROCK`.
2. **AWS-Profil / SSO**: Profilname in den Settings oder `AWS_PROFILE` (vorher `aws sso login --profile …`).
3. **IAM-Credentials / Rolle**: `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, ECS-/EKS-/EC2-Rollen – Standard-AWS-Credential-Chain.

Region über die Settings oder `AWS_REGION`. In EU-Regionen die `eu.*`-Inference-Profile verwenden.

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
| **Repositories** | 1..n, sortiert, je **GitHub** (`owner/repo`) oder **GitLab** (`group/subgroup/project`, gitlab.com oder self-managed). Pro Ticket wird ein **Ziel-Repository** gewählt (Default: das erste) – dort entstehen `openspec/changes/<id>/` und der Feature Branch. Alle weiteren Repositories des Projekts liest der Agent als read-only Kontext (z. B. Frontend + Backend). |

Pro Projekt und Ticket gibt es genau einen Spec-Change. Mehrere Projekte können dasselbe Repository nutzen; existierende Branches werden auch dann nie überschrieben.

### Status pro Ticket

| Status | Aktion |
| --- | --- |
| No Specs | Ziel-Repository wählen, **Create Specs** (plus Erkennung bereits vorhandener Specs/Branches in allen Projekt-Repos mit Import) |
| Generating | Live-Agent-Log (SSE), Cancel |
| Draft | Specs ansehen (Rendered/Source/Diff), **Update Specs**, Validate, **Undo last change**, **Create Branch** |
| Published | **Open GitHub Branch** + Handover-Snippet |
| Error | **Retry** |

### Agent

Pi-Agent (`@mariozechner/pi-agent-core`) mit einem kleinen, isolierten Tool-Set:

| Tool | Zweck |
| --- | --- |
| `get_jira_issue` | Ticket-Kontext (auch Parent/verlinkte Tickets) |
| `list_repository_files`, `read_repository_file`, `search_repository` | Read-only Snapshot des Base Branch (Tarball via GitHub API); bei Projekten mit mehreren Repos mit optionalem Parameter `repository` |
| `read_specs` | Draft-Artefakte bzw. bestehende `openspec/specs` des Ziel-Repos |
| `write_spec`, `delete_spec` | Artefakte im Draft (DB) – nie direkt im Repo |
| `validate_specs` | `openspec validate` in einer Sandbox mit den bestehenden Repo-Specs |

Die OpenSpec-Artefakt-Instruktionen werden zur Laufzeit per `openspec instructions` aus dem Schema des Repos geholt. Nach jedem Lauf validiert das Backend erneut und lässt den Agenten bei Fehlern bis zu zweimal nachbessern. Fehlende Informationen landen als **Assumptions** / **Open Questions** in `design.md`.

**Refinement** ist kein Chat: Jeder Lauf erhält Ticket, aktuelle Specs, Repo-Kontext und die neue Anweisung. **Undo** setzt alle Dateien eines Laufs auf den vorherigen Stand zurück (einstufig).

### GitHub & GitLab

Alle Git-Operationen laufen über eine kleine Provider-Abstraktion (`src/lib/scm/`): GitHub via Octokit, GitLab via REST API v4. Snapshot, Erkennung bestehender Specs/Branches und die Publish-Regeln sind provider-unabhängig.

| | GitHub | GitLab |
| --- | --- | --- |
| Token | Fine-grained PAT (Resource owner = Org, Contents R/W) oder classic PAT `repo` | Personal/Group/Project Access Token mit Scope `api`, mind. Rolle Developer |
| Snapshot | Tarball-API | `repository/archive.tar.gz` |
| Publish | Tree + Commit, dann Ref anlegen (atomar) | Branch am Base-Commit anlegen (atomar, schlägt fehl wenn vorhanden), dann **ein** Commit über die Commits-API (create/update je Datei); bei Fehler wird der leere Branch wieder gelöscht |
| Branch-Link | `…/tree/<branch>` | `…/-/tree/<branch>` |

### Publishing

Deterministischer Backend-Code: validieren → Branch `feature/<KEY>-<slug>` vom Base Branch → ein Commit `docs(spec): add OpenSpec for <KEY>` mit `openspec/changes/<change-id>/**` (plus `openspec/config.yaml`, falls im Repo nicht vorhanden). Existierende Branches werden erkannt und nie überschrieben.

## Projektstruktur

```
src/
├── app/                  # Next.js App Router: Workspace (/), Projects, Settings, API-Routen (/api/**, Tickets unter /api/projects/[id]/…)
├── components/           # ticket-sidebar, ticket-details, spec-viewer, spec-refinement, agent-activity, projects, settings
└── lib/
    ├── jira/             # REST-Client, Wiki→Markdown
    ├── scm/              # GitHub (Octokit) & GitLab (REST v4) Provider, Snapshot, Erkennung, Publish
    ├── agent/            # runtime.ts, tools/, prompts/, model.ts, events.ts (SSE-Registry)
    ├── openspec/         # CLI-Wrapper: Sandbox, Validierung, Instruktionen
    ├── specs/            # Lifecycle-Service, Artefakte + Undo
    ├── projects.ts       # Projekte (Board + Repositories)
    └── db/               # Prisma (SQLite, better-sqlite3 Adapter)
prisma/schema.prisma      # Settings, Project, ProjectRepository, SpecChange, SpecArtifact, AgentRun
scripts/mock-services.mjs # Offline-Mocks für Demo & E2E
```

## Bewusst nicht enthalten

SSO, Multi-User, Rollen, Review-Workflow, Pull Requests, Jira Write-back, Specs über mehrere Repos hinweg (ein Change lebt immer in genau einem Ziel-Repo), Job-Queue, RAG – siehe PoC-Spezifikation. Laufende Agent-Runs leben im Node-Prozess; ein Neustart markiert sie als unterbrochen (Retry möglich).
