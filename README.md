# SpecHub – PoC v0.1

**Jira-Ticket oder GitHub-Issue → repository-aware OpenSpec Change → GitHub/GitLab Feature Branch → Implementierung mit Claude Code (im eigenen Terminal) → PR/MR → Merge.**

SpecHub lädt Tickets eines Jira-Boards oder die Issues eines GitHub Projects, lässt einen [Pi](https://github.com/badlogic/pi-mono)-Agenten Ticket und Codebase analysieren und daraus einen [OpenSpec](https://github.com/Fission-AI/OpenSpec)-Change (`proposal.md`, Spec-Deltas, `design.md`, `tasks.md`) erzeugen. Die Specs werden mit der OpenSpec CLI validiert, können per natürlicher Sprache überarbeitet werden und landen per Klick als einzelner Commit in einem Feature Branch. Bei Projekten mit mehreren Repositories bekommt jedes betroffene Repository seinen eigenen Change und Branch. Die Implementierung übernimmst du mit **Claude Code in deinem Terminal**: SpecHub checkt den Feature Branch im lokalen Klon aus, gibt dir den fertigen Prompt und zeigt live Tasks (Haken), Commits und geänderte Dateien.

```
Configure → Explore → Select → Generate Specs → Refine → Create Branch(es) → Implement (Claude Code lokal) → Review → PR/MR → Merge
```

Außerdem: **Reviews** – eigene offene PRs/MRs und Review-Anfragen (GitHub + GitLab) an einem Ort, ein Claude-Review-Agent pro PR/MR, gesteuert über einen **Skill**, mit Inline-Kommentaren, Executive Summary und Bewertung (1–10).

## Schnellstart

```bash
npm install                 # generiert auch den Prisma Client
cp .env.example .env        # optional: LLM-/AWS-Defaults setzen
npm run dev                 # wendet Migrationen an und startet http://localhost:3000
```

Dann unter **Settings** die Verbindungen zu Jira, GitHub und/oder GitLab sowie dem LLM konfigurieren (jeweils mit „Test connection“) und unter **Settings → Projects** ein Projekt anlegen: **eine Ticket-Quelle (Jira-Board *oder* GitHub Project) + ein oder mehrere Repositories** (GitHub oder GitLab, mischbar, je mit Base Branch). Es gibt zwei **Workspaces**: **Dev** (beruflich) und **Sihu** (privat) – umgeschaltet oben rechts im Header (Cookie `spechub-workspace`). Jeder Workspace hat **eigene Settings** (Jira, GitHub/GitLab, LLM, Claude, lokaler Ordner, Review – je eine Zeile in `Settings`, Dev = id 1, Sihu = id 2; ein neuer Workspace startet leer) und **eigene Projekte**. Die Seiten zeigen immer nur Daten des aktiven Workspaces; Requests tragen `?workspace=`, bei Projekt-URLs entscheidet der Workspace des Projekts (`src/lib/workspace-context.ts`, auch für Hintergrund-Runs).

**Aufbau der App** – die Seiten bilden die Stufen eines Tickets ab:

| Seite | Stufe |
|---|---|
| **Overview** (`/`) | Pipeline-Board: Ticket → Specs → Implement → Review → Pull request → Merged. Jede Karte steht in ihrer aktuellen Stufe (Agent läuft, Fehler, Feedback hervorgehoben) und führt zur passenden Seite. |
| **Specs** (`/specs`) | Specs erzeugen, überarbeiten, validieren, auf den Feature Branch veröffentlichen |
| **Implement** (`/implement`) | nur Tickets mit veröffentlichten Specs: lokalen Klon finden, Feature Branch auschecken, **Prompt für Claude Code** kopieren, Task-Haken, Commits, geänderte Dateien (aktualisiert sich alle 10 s); darunter Specs und Ticket |
| **Review** (`/reviews`) | Review-Agent auf Pull/Merge Requests |

Stufenlogik der Übersicht: kein Change → *Ticket* · Specs nicht veröffentlicht → *Specs* · Tasks (`tasks.md`) noch nicht alle abgehakt → *Implement* · alle Tasks erledigt, aber noch kein PR/MR oder nur Draft → *Review* · PR/MR offen und nicht mehr Draft → *Pull request* (mit Status „Waiting for review“ / „N open comments“ / „Feedback addressed“; bei Feedback führt **Back to Implement** zur Implement-Seite, **Merge** öffnet den PR) · gemergt → *Merged*. Der PR-Zustand wird live von GitHub/GitLab geladen (kurz gecacht); der Draft-Status wird dort gesetzt, SpecHub kann einen PR nicht auf „ready“ stellen.

**Mehrere Repositories pro Ticket:** Ein Ticket hat meist ein Repository, kann aber mehrere haben – jedes bekommt eigenen Branch und eigenen PR/MR. Das Ticket wechselt erst nach *Pull request*, wenn **jedes** Repository einen offenen, nicht-Draft PR (oder einen gemergten) hat, und landet automatisch in *Merged* (Jira → Done), sobald **alle** PRs gemergt sind. Die Karte listet jeden PR einzeln (inkl. offener Kommentare) mit eigenem Merge-Link.

**Manuell verschieben:** Jede Karte hat oben rechts ein Menü („Move to…“) – auch für Tickets ohne Repository (z. B. ADRs). Jira zieht mit (Ticket → To Do, Implement → In Progress, Review/Pull request → Review, Merged → Done; *Specs* hat keinen Jira-Status). Die manuelle Stufe gilt, bis sich die automatisch ermittelte Stufe ändert (Pipeline oder Jira-Status), „Back to automatic“ hebt sie sofort auf. Dasselbe Menü („Stage: …“) gibt es im Kopf jeder Ticket-Seite; bei Tickets ohne Specs steht dort auch „No code ticket (e.g. ADR)…“.

**Archiv:** Tickets, die länger als 7 Tage in *Merged* stehen (letzte Änderung bzw. manuelles Verschieben nach Merged), werden ausgeblendet; unter der Spalte *Merged* blendet „Show archived (n)“ sie wieder ein.

**Review-Anfragen:** Pull/Merge Requests anderer, bei denen du Reviewer bist (Repos der Workspace-Projekte), erscheinen als blaue „To review“-Karten in der Spalte *Review*.

**Ticket-Status (Jira / GitHub Project):** Tickets **ohne** SpecHub-Change werden nach ihrem Jira-Status eingeordnet (To Do / Ready → *Ticket*, In Progress → *Implement*, Review → *Review*, Done → *Merged*, max. 10). Tickets **mit** Change folgen der Pipeline, und SpecHub schreibt zurück (Settings → *Ticket status*, abschaltbar, Statusnamen konfigurierbar; bei GitHub Projects wird das Feld „Status“ gesetzt – „In progress“ = „In Progress“, „Todo“ = „To Do“ –, ein geschlossenes Issue, das manuell zurückgeschoben wird, wieder geöffnet, und ein PR ohne weitere Repos schließt das Issue per `Closes owner/repo#n`): Specs veröffentlicht → *In Progress* · alle Tasks erledigt bzw. PR offen → *Review* · gemergt → *Done*. Pro Ticket wird jede Stufe einmal gesetzt (`SpecChange.jiraSynced`) – manuelle Änderungen in Jira bleiben bis zur nächsten Stufe stehen, ein Ticket, das schon weiter ist, wird beim ersten Sync nicht zurückgezogen. Fehler (z. B. keine passende Transition, abgelaufene Session) erscheinen an der Karte und werden nach 5 Minuten bzw. bei der nächsten Stufe erneut versucht.

### Demo ohne Zugangsdaten (Mock-Services)

```bash
npm run mock    # Jira :4010, GitHub :4011, scripted LLM :4012, GitLab :4013, scripted Claude :4014
```

Settings: Jira `http://localhost:4010` (beliebige E-Mail/Token), GitHub API URL `http://localhost:4011` (beliebiger Token), LLM-Provider `openai-compatible`, Base URL `http://localhost:4012/v1`, Model `mock-spec-agent`. GitLab URL `http://localhost:4013` (beliebiger Token). Projekt: Board `DEV Scrum Board`, Repositories GitHub `acme/shop` (Backend), optional GitHub `acme/shop-web` (Frontend) und/oder GitLab `acme/platform/shop-api` (enthält bereits einen importierbaren Change für DEV-150). DEV-142 und DEV-150 sind dem aktuellen Benutzer zugewiesen („Only mine“). Der Mock-GitHub hält Branches nur im Speicher. Jira/GitHub-Mocks lassen sich auch mit echtem LLM (z. B. Bedrock) kombinieren.

Implementierung gegen die Mocks: Claude-Authentifizierung „Anthropic API key“ (beliebiger Key), Claude Base URL `http://localhost:4014`. Da die Mock-Repos keine echten Dependencies haben, in den Repository-Einstellungen des Projekts *Setup* = `true` und *Checks* = `test: node --test` eintragen. Der Mock steuert das echte Claude-Code-Binary: Code + Test schreiben, Tasks abhaken, committen, `run_checks`.

Reviews gegen die Mocks: dieselben Claude-Settings; unter **Reviews** erscheinen GitLab `acme/platform/shop-api` !1 (Review-Anfrage, enthält eine SQL-Injection) und !2 (eigener MR) sowie GitHub `acme/shop` #1 (Review-Anfrage) und #2 (eigener PR). Der gescriptete Reviewer liest den Diff, versucht einmal `~/.ssh` zu lesen (wird von der Policy abgelehnt), legt Kommentare an und reicht Summary + Rating ein.

## Konfiguration

| Bereich | Hinweise |
| --- | --- |
| **Jira** | Cloud: E-Mail + API-Token (Basic). Server/Data Center: Personal Access Token (Bearer). Akzeptanzkriterien werden aus einem Feld „Acceptance Criteria“/„Akzeptanzkriterien“ erkannt oder über eine Custom-Field-ID gesetzt. Nur lesend – kein Write-back. |
| **GitHub** | Fine-grained PAT mit *Contents: Read & write* auf dem Ziel-Repo. GitHub Enterprise über „API URL“. Base Branch default `main`. Für GitHub Projects als Ticket-Quelle zusätzlich Zugriff auf Projects: Classic PAT mit Scope `project` (`read:project` reicht ohne Status-Sync) bzw. die Projects-Berechtigung. |
| **Ticket-Quelle** | Pro Projekt (Settings → Projects → *Tickets*): **Jira board** oder **GitHub Project** (v2, User- oder Org-Projekt; „Load projects“ oder Projekt-URL einfügen). Bei GitHub sind die Issues (und Draft-Issues) des Projects die Tickets: Key `<REPO>-<Nummer>` (Repo-Name groß, andere Zeichen → `_`, z. B. `SHOP_WEB-3`), Drafts `DRAFT-<Item-Id>`. Ein Iteration-Feld gruppiert wie Sprints (aktuell → kommend → „No iteration“ → abgeschlossen), sonst „Board“ + Status „Backlog“. Akzeptanzkriterien = Abschnitt „## Acceptance criteria“/„Akzeptanzkriterien“ der Issue-Beschreibung; Iteration → Sprint, Milestone, Labels, Kommentare, Parent/Sub-Issues und schließende PRs gehen in den Agent-Kontext. „Only mine“ = dem Token-Account zugewiesen. Neue Projekte im Sihu-Workspace starten mit GitHub. |
| **Agent-Engine** | **Pi agent** (Default) oder **Claude Agent SDK** – umschaltbar unter Settings → „Spec agent“ (oder `SPECHUB_AGENT_ENGINE`). Tools, Prompts und Validierung sind für beide Engines identisch. |
| **LLM (Pi)** | Default **Amazon Bedrock** (`eu.anthropic.claude-sonnet-4-6`, `eu-central-1`). Alle Pi-Provider (Anthropic, OpenAI, Azure, OpenRouter, …) sowie beliebige OpenAI-kompatible Endpunkte sind wählbar. |
| **Claude Agent SDK** | Anthropic-API-Key **oder** Claude-OAuth-Token (Team/Enterprise-Account), Modell default `claude-opus-5-5`, optional Base URL für ein LLM-Gateway. |
| **Code Review** | Settings → „Code review“: Modell + Thinking-Level (Default `claude-opus-5-5` / `high`), Default-Skill (`code-review`), zusätzliche Skill-Verzeichnisse. Nutzt die Claude-Agent-SDK-Credentials. |
| **Lokale Repositories** | Settings → „Local repositories“: Ordner mit deinen Klonen (pro Workspace, z. B. Dev = Arbeitsordner, Sihu = Sidehustle). SpecHub findet den Klon eines Repositories über dessen Git-Remote (SSH/HTTPS egal), liest Branch, Commits und Dateien per `git` und checkt den Feature Branch aus (Fetch mit dem konfigurierten Token, nie mit uncommitteten Änderungen). In Docker muss der Ordner gemountet sein: `SPECHUB_REPOS_DIR` (Default `~/dev`) und optional ein zweiter Ordner `SPECHUB_EXTRA_REPOS_DIR` (z. B. `~/sihu`) werden unter demselben Pfad eingehängt. |

### Amazon Bedrock

Authentifizierung über eine der folgenden Varianten:

1. **Bedrock API Key** in den Settings (wird verschlüsselt gespeichert) oder `AWS_BEARER_TOKEN_BEDROCK`.
2. **AWS-Profil / SSO**: Profilname in den Settings oder `AWS_PROFILE` (vorher `aws sso login --profile …`).
3. **IAM-Credentials / Rolle**: `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, ECS-/EKS-/EC2-Rollen – Standard-AWS-Credential-Chain.

Region über die Settings oder `AWS_REGION`. In EU-Regionen die `eu.*`-Inference-Profile verwenden.

### Claude Agent SDK

Die Engine startet Claude Code (`@anthropic-ai/claude-agent-sdk`, native Binary aus den `optionalDependencies`) als Subprozess – vollständig isoliert: keine eingebauten Tools (Bash, Read, Write …), keine lokalen `~/.claude`-Settings, Hooks, Skills oder `CLAUDE.md`, keine claude.ai-Connectors, keine gespeicherten Sessions. Der Agent sieht nur die SpecHub-Tools (als In-Process-MCP-Server `mcp__spechub__*`). Das gilt für die Spec-Generierung; der Review-Agent nutzt eingebaute Tools nur lesend (siehe [Code Reviews](#code-reviews)).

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
| **Only mine** | Pro Projekt (Default: an), in der Ticket-Liste umschaltbar: nur Tickets mit `assignee = currentUser()` – also dem Account der Jira-Verbindung. Leere zukünftige/abgeschlossene Sprints werden dann ausgeblendet. |
| **Repositories** | 1..n, sortiert, je **GitHub** (`owner/repo`) oder **GitLab** (`group/subgroup/project`, gitlab.com oder self-managed). Pro Ticket: **„All affected repositories“** (Default bei mehreren Repos) – der Agent legt in jedem Repository, das Code-Änderungen braucht, einen eigenen, in sich vollständigen Change `openspec/changes/<id>/` an (gleiche Change-ID, Vertrag zwischen den Repos unter *Impact*), **oder** genau ein Ziel-Repository. Nicht betroffene Repositories liest der Agent als read-only Kontext. |

Pro Projekt und Ticket gibt es genau einen Spec-Change. Mehrere Projekte können dasselbe Repository nutzen; existierende Branches werden auch dann nie überschrieben.

### Status pro Ticket

| Status | Aktion |
| --- | --- |
| No Specs | Ziel-Repository wählen, **Create Specs** (plus Erkennung bereits vorhandener Specs/Branches in allen Projekt-Repos mit Import) |
| Generating | Live-Agent-Log (SSE), Cancel |
| Draft | Specs ansehen (Rendered/Source/Diff), **Update Specs**, Validate, **Undo last change**, **Create Branch** |
| Published | Branch-Links (pro Repo) + **Implement**-Ansicht (siehe unten), **Create draft PR/MR** |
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

Die OpenSpec-Artefakt-Instruktionen werden zur Laufzeit per `openspec instructions` aus dem Schema des Changes geholt. Standard ist SpecHubs eigenes Schema **`spechub`** (`schemas/spechub/`, siehe [OpenSpec-Schema](#openspec-schema-spechub)); nur wenn das Repo in `openspec/config.yaml` ein eigenes Schema (≠ `spec-driven`) konfiguriert, wird dieses verwendet. Nach jedem Lauf validiert das Backend erneut und lässt den Agenten bei Fehlern bis zu zweimal nachbessern. Fehlende Informationen landen als **Assumptions** / **Open Questions** in `design.md`.

**Refinement** ist kein Chat: Jeder Lauf erhält Ticket, aktuelle Specs, Repo-Kontext und die neue Anweisung. **Undo** setzt alle Dateien eines Laufs auf den vorherigen Stand zurück (einstufig).

### OpenSpec-Schema `spechub`

`schemas/spechub/` (`schema.yaml` + `templates/`) ist das Vanilla-Schema `spec-driven` von OpenSpec, angepasst an SpecHub:

| Artefakt | Anpassung |
| --- | --- |
| `proposal.md` | Abschnitt **Ticket** (Jira-Key) und **Acceptance Criteria** – jedes Kriterium des Tickets zeigt auf die Szenarien, die es abdecken (Review gegen das Ticket) |
| `design.md` | immer anlegen; feste Abschnitte **Human Involvement**, **Assumptions**, **Open Questions** (statt „frag den User“ – der Lauf ist nicht interaktiv, beantwortet wird per Refinement) |
| `tasks.md` | **Owner pro Task**: ohne Tag = Coding-Agent (Claude Code), `- [ ] 1.2 [human] …` = Entwickler (Credentials, Entscheidungen, externe Systeme, manuelle/visuelle Prüfung, Rollout). Human-Tasks sagen konkret was, wann fertig und welche Tasks sie brauchen (`– needed by 3.1`). Keine Tasks für Branch, Push, PR/MR, Jira, Archivierung – die übernimmt SpecHub. |
| `apply` | Regeln für Claude Code (`openspec instructions apply`, z. B. über `/opsx:apply`): Tasks sofort abhaken, `[human]`-Tasks überspringen und nie abhaken, bei Abhängigkeit stoppen und melden, kleine Commits, nicht pushen, Specs nicht an den Code anpassen |

**Installation in den Repositories:** OpenSpec löst das Schema eines Changes projekt-lokal auf (`openspec/schemas/<name>/`). Beim Generieren/Validieren legt SpecHub das Schema in die Sandbox; beim **Create Branch** kommt es mit in den Commit (`openspec/schemas/spechub/**`), falls das Repo es noch nicht oder in älterer `version` hat – zusammen mit `openspec/config.yaml` (`schema: spechub`, nur wenn nicht vorhanden) und `.openspec.yaml` des Changes. Damit funktionieren `openspec validate`/`instructions apply` und OpenSpecs Claude-Skills auch lokal. Schema ändern = Dateien anpassen und `version` erhöhen; das nächste veröffentlichte Ticket aktualisiert die Kopie im Repo. Bestehende Changes mit `spec-driven` bleiben unverändert (Tasks ohne Tag gelten als Agent-Tasks).

**Sichtbarkeit:** Specs (Draft) zeigen oben *Open questions* und *Tasks for you*; Implement zeigt *Your tasks* (abhakbar, sobald der Branch ausgecheckt ist) und markiert Human-Tasks mit „You“; die Overview-Karte trägt ein violettes Badge mit der Zahl offener Human-Tasks, und sind nur noch diese offen, steht das Ticket hervorgehoben auf „Agent tasks done – N tasks for you left“. Der kopierte Claude-Code-Befehl enthält die `[human]`-Regel auch für Repos mit eigenem Schema.

### Implementierung (Claude Code im Terminal)

Es gibt keinen Implementierungs-Agenten in SpecHub – du arbeitest mit Claude Code in deinem Terminal, SpecHub liefert Vorbereitung und Überblick:

1. **Klon finden** – SpecHub durchsucht den lokalen Ordner des Workspaces (bis 3 Ebenen) nach Git-Repositories und ordnet sie über ihre Remote-URL dem Repository des Projekts zu.
2. **Branch auschecken** – die Ansicht zeigt pro Repository, ob der Feature Branch ausgecheckt ist (sonst auf welchem Branch der Klon steht, ob es uncommittete Änderungen gibt, ↑ nicht gepusht / ↓ hinterher). **Check out branch** holt den Branch (Fetch mit dem Token aus den Settings, nicht mit deinen SSH-Keys) und wechselt dorthin; ein Klon mit uncommitteten Änderungen auf einem anderen Branch wird nicht angefasst. Git-Hooks des Klons laufen dabei nicht.
3. **Prompt** – **Copy prompt** kopiert nur den Prompt (wie **Copy fix prompt** bei Reviews) zum Einfügen in Claude Code im ausgecheckten Branch; er verweist auf `openspec/changes/<id>`, `tasks.md` und bei mehreren Repositories auf die jeweils anderen.
4. **Push & Base Branch** – **Push** schiebt Claude Codes Commits (nur Fast-Forward, nie force). Die Konfliktprüfung zeigt, ob der Branch sauber in den Base Branch mergt und wie viele Commits der Base Branch voraus ist. Ist er voraus und konfliktfrei, holt **Merge <base> into branch** ihn per Merge (kein Rebase) in den lokalen Branch – im Arbeitsverzeichnis, wenn der Branch ausgecheckt ist (nur ohne uncommittete Änderungen), sonst ohne den Klon anzufassen. Gepusht wird danach mit **Push**. Autor des Merge-Commits ist die Git-Identität des Klons, sonst der Besitzer des Tokens. Bei Konflikten: Prompt für Claude Code kopieren.
5. **Fortschritt** – Tasks aus `tasks.md` mit Haken und Fortschrittsbalken (live aus dem Arbeitsverzeichnis, solange der Branch ausgecheckt ist, sonst vom gepushten Branch), Commits seit dem Base Branch (lokale, noch nicht gepushte markiert) und geänderte Dateien mit +/− (uncommittete markiert).
6. **PR/MR** – **Create draft PR/MR** legt pro Repository einen Draft mit Ticket-Link, Why/What aus `proposal.md` und Task-Stand an. Gepusht wird von dir (`git push`).

### Code Reviews

Seite **Reviews** (`/reviews`, `src/lib/review/`):

| | |
| --- | --- |
| **Inbox** | Offene PRs/MRs aller verbundenen Provider, gruppiert in **„Waiting for my review“** (GitHub `review-requested:@me`, GitLab `reviewer_id` = Token-User) und **„Created by me“**. Badge mit Status/Rating des letzten Reviews. |
| **Review-Agent** | Pro PR/MR: Skill wählen, **Assign review agent**. Claude bekommt einen read-only Workspace (Merge-Base als Commit `review-base`, Head als `HEAD`; Diff = `git diff review-base...HEAD`) und den Skill im Systemprompt (Zusatzdateien des Skills liegen daneben). Live-Log, Cancel, beliebig viele Reviews pro PR/MR (Historie). |
| **Skills** | Ordner mit `SKILL.md` (Frontmatter `name`/`description`). Suchreihenfolge: konfigurierte Verzeichnisse → `~/.claude/skills` → mitgelieferte `skills/` (`code-review`). Die Ausgabe läuft immer über die SpecHub-Tools – Ausgabeanweisungen eines Skills (z. B. „schreibe `code-review.md`“) werden übersteuert. |
| **Kommentare** | `add_review_comment` auf Datei + Zeile (neue oder alte Seite, optional Bereich) mit Severity (*blocker, major, minor, nit, question, praise*), Begründung und optionalem Code-Vorschlag. Zeilen außerhalb des Diffs werden abgelehnt. |
| **Follow-up** | Gibt es schon ein fertiges Review, wählt man **Follow-up review** (Default) oder **Independent review**. Das Follow-up bekommt die Findings des letzten Reviews mit ihrem Status (veröffentlicht / Entwurf / *verworfen* = von dir abgelehnt, wird nicht wiederholt), die **Antworten auf GitHub/GitLab** zu den veröffentlichten Kommentaren und die übrige Diskussion. Der zuletzt geprüfte Head liegt als `review-previous` im Workspace (`git diff review-previous HEAD` = Änderungen seit dem letzten Review). Pro altem Finding: `assess_previous_finding` → *resolved*, *open*, *explained* (Begründung des Autors überzeugt) oder *obsolete*; `submit_review` erst, wenn alle eingeordnet sind. Offene, veröffentlichte Findings werden nicht neu kommentiert, sondern ins nächste Follow-up weitergetragen. Summary mit Rating-Verlauf (z. B. 3/10 → 8/10) und Status jedes alten Findings. |
| **Ergebnis** | `submit_review`: Executive Summary, **Rating 1–10**, Verdict (*Approve, Approve with comments, Changes requested, Needs human review*) + Begründung. „Approve“ ist bei offenen Blockern/Majors/Fragen nicht möglich. |
| **Veröffentlichen** | Kommentare sind **Entwürfe**: im Diff ansehen, bearbeiten, verwerfen und **selbst ergänzen** (Hover über die Zeilennummer → „+“, Schweregrad/Titel/Text; ohne „AI-generated“-Footer, Badge „You“), dann einzeln oder gesammelt mit **Send review** (plus Summary als Kommentar) auf GitHub/GitLab posten – optional automatisch nach dem Lauf. Inline über `pulls.createReviewComment` bzw. GitLab-Discussions mit Diff-Position (inkl. Suggestion-Blöcken); lehnt der Provider eine Position ab, wird der Kommentar als normaler Kommentar mit Datei/Zeile gepostet. GitLab-Mehrzeilen-Kommentare hängen an der letzten Zeile. |
| **Reviewed → Autor → Re-Review** | Hast du bei einem PR/MR **anderer** Kommentare gesendet oder ihn **approved**, wandert er im Board von *Review* nach *Pull request* („Waiting for author“ / „Approved“). Pusht der Autor neue Commits, kommt er mit „Updated – review again“ zurück nach *Review* (Follow-up-Review starten, nur die neuen Änderungen). In der Detailansicht: **Approve** und **Merge** (mit Bestätigung; der Head muss noch der sein, den du gesehen hast). Merge-Methode bei GitHub: Merge-Commit, sonst Squash, sonst Rebase – je nach Repo-Einstellung. |
| **Findings an den Fix-Agenten** | **Copy fix prompt (N)** kopiert die offenen, nicht verworfenen Findings (nach Schweregrad, mit Datei:Zeile, Begründung und Suggestion) als fertigen Prompt für Claude Code im Branch des PRs. Verwerfen im Diff wirkt direkt auf den Prompt. |
| **Fix locally** | Nur bei eigenen offenen PRs/MRs und nur, solange der Fix-Prompt etwas enthält (Findings oder offene Kommentare) oder lokale Commits noch nicht gepusht sind: Source Branch im lokalen Klon auschecken, Fix-Prompt dort in Claude Code einfügen, Commits pushen, Konfliktprüfung und **Merge <target> into branch**. Hat nichts mit dem Review-Agenten zu tun, der in einem eigenen read-only Workspace läuft. |

**Sicherheit** (`src/lib/review/policy.ts`): Der MR-Code ist nicht vertrauenswürdig und wird **nie ausgeführt**. Arbeitsbaum read-only, keine Write/Edit-Tools, Bash nur mit Allowlist lesender Befehle (`git log/diff/show/blame`, `grep`, `rg`, `find`, `cat`, `sed -n`, …) ohne Umleitungen, keine Pfade außerhalb des Workspaces, kein Web. Repo-Hooks, `CLAUDE.md`/Settings/Skills **des Repositories werden nicht geladen**; Tokens sind aus der Umgebung entfernt. Prompt Injection in Beschreibung/Code wird nur per Anweisung abgewehrt – Ergebnisse vor dem Veröffentlichen prüfen. Der Workspace wird nach dem Lauf gelöscht.

Token-Rechte: GitHub zusätzlich *Pull requests: Read & write* (Kommentare) – die Suche über `@me` funktioniert mit jedem PAT. GitLab Scope `api` bzw. fine-grained die Review-Rechte aus der Liste unten – wichtig: **Merge Request** Read zusätzlich unter *User* (die PR/MR-Liste nutzt den globalen Endpoint `/merge_requests`) und **User** Read (eigene User-ID für „Waiting for my review“).

### GitHub & GitLab

Alle Git-Operationen laufen über eine kleine Provider-Abstraktion (`src/lib/scm/`): GitHub via Octokit, GitLab via REST API v4. Snapshot, Erkennung bestehender Specs/Branches und die Publish-Regeln sind provider-unabhängig.

| | GitHub | GitLab |
| --- | --- | --- |
| Token | Fine-grained PAT (Resource owner = Org, Contents R/W) oder classic PAT `repo` | Classic PAT / Group / Project Access Token mit Scope `api` **oder** Fine-grained PAT (s. u.), jeweils mind. Rolle Developer |
| Snapshot | Tarball-API | `repository/archive.tar.gz` |
| Publish | Tree + Commit, dann Ref anlegen (atomar) | Branch am Base-Commit anlegen (atomar, schlägt fehl wenn vorhanden), dann **ein** Commit über die Commits-API (create/update je Datei); bei Fehler wird der leere Branch wieder gelöscht |
| Draft PR/MR | `pulls.create` mit `draft: true` | Merge Request mit Titel-Präfix `Draft:` |
| Branch-Link | `…/tree/<branch>` | `…/-/tree/<branch>` |

**GitLab Fine-grained PAT** (GitLab ≥ 19.2) – minimale Berechtigungen:

- *Group and project* (Gruppe/Projekte der Repos auswählen): **Project** Read, **Member** Read, **Repository** Read, **Branch** Read/Create/Delete, **Commit** Create
- *User*: **User** Read (Verbindungstest, Rechteprüfung, Reviewer-Filter), **Project** Read (Projektliste im Editor)
- Für **Reviews** zusätzlich – *Group and project*: **Merge Request** Read + Create (Create = Inline-Kommentare im Diff), **Work Item** Create (Summary/allgemeine Kommentare); *User*: **Merge Request** Read (Liste „Created by me“ / „Waiting for my review“)

### Publishing

Deterministischer Backend-Code: validieren (pro Repository) → in jedem Repository mit Specs Branch `feature/<KEY>-<slug>` vom Base Branch → ein Commit `docs(spec): add OpenSpec for <KEY>` mit `openspec/changes/<change-id>/**` (plus `openspec/config.yaml`, falls im Repo nicht vorhanden). Existierende Branches werden erkannt und nie überschrieben. Scheitert ein Repository, bleiben die erfolgreichen Branches erhalten und „Create Branches“ kann erneut ausgeführt werden. Für Push und PRs braucht der Token zusätzlich *Pull requests: Read & write* (GitHub) bzw. Merge-Request-Rechte (GitLab).

## Projektstruktur

```
src/
├── app/                  # Next.js App Router: Overview (/), Specs, Implement, Reviews, Settings (Connections + Projects), API-Routen (/api/**, Tickets unter /api/projects/[id]/…)
├── components/           # ticket-sidebar, ticket-details, reviews, implementation, spec-viewer, spec-refinement, agent-activity, projects, settings
└── lib/
    ├── jira/             # REST-Client, Wiki→Markdown, Status-Sync (sync.ts, für alle Ticket-Quellen)
    ├── tickets/          # Ticket-Quelle pro Projekt: tracker.ts (Jira | GitHub), github.ts (GitHub Projects v2 über GraphQL)
    ├── scm/              # GitHub (Octokit) & GitLab (REST v4) Provider, Snapshot, Erkennung, Publish
    ├── agent/            # runtime.ts, engines/ (pi, claude-agent-sdk), tools/, prompts/, events.ts (SSE-Registry)
    ├── openspec/         # CLI-Wrapper: Sandbox, Validierung, Instruktionen
    ├── specs/            # Lifecycle-Service, Artefakte + Undo, Repositories pro Change
    ├── local/            # Lokale Klone: Suche, Checkout, Commits/Dateien, Tasks (tasks.md)
    ├── impl/             # Reste der früheren Implementierung, die der Review-Agent mitnutzt (git, policy, checks, workspace)
    ├── review/           # Code Reviews: service, runtime, workspace, policy, tools, skills, publish, diff
    ├── projects.ts       # Projekte (Board + Repositories)
    └── db/               # Prisma (SQLite, better-sqlite3 Adapter)
prisma/schema.prisma      # Settings, Project, ProjectRepository, SpecChange, ChangeRepo, SpecArtifact, AgentRun, CodeReview, ReviewComment
skills/code-review/       # Mitgelieferter Default-Skill für Reviews
schemas/spechub/          # SpecHubs OpenSpec-Schema (Artefakt-Instruktionen, Templates, apply-Regeln)
scripts/mock-services.mjs # Offline-Mocks für Demo & E2E
```

## Bewusst nicht enthalten

SSO, Multi-User, Rollen, Review-Workflow in SpecHub (Reviews laufen im Draft PR/MR), Jira-Write-back über den Status hinaus (Kommentare, Felder), Job-Queue, RAG – siehe PoC-Spezifikation. Laufende Agent-Runs (Specs, Reviews) leben im Node-Prozess; ein Neustart markiert sie als unterbrochen.
