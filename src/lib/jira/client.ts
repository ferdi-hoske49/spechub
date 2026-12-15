import "server-only";
import { AppError, ConfigError } from "@/lib/errors";
import { getJiraConfig, type JiraConfig } from "@/lib/settings";
import { adfToText, jiraWikiToMarkdown } from "./wiki";
import type { BoardTickets, JiraBoard, TicketDetail, TicketGroup, TicketSummary } from "./types";

const LIST_FIELDS = "summary,status,issuetype,priority,assignee,updated";
const MAX_ISSUES_PER_GROUP = 300;
const MAX_CLOSED_SPRINTS = 5;

/* eslint-disable @typescript-eslint/no-explicit-any */

export class JiraClient {
  constructor(private cfg: JiraConfig) {}

  static async fromSettings(overrides?: Partial<JiraConfig>) {
    return new JiraClient(await getJiraConfig(overrides));
  }

  get baseUrl() {
    return this.cfg.baseUrl;
  }

  private authHeaders(): Record<string, string> {
    // Crowd SSO session cookie (crowd.token_key) – used behind a SAML/SSO proxy that
    // rejects Authorization headers. The value is a browser session token, not a PAT.
    if (this.cfg.authType === "crowd") return { Cookie: `crowd.token_key=${this.cfg.token}` };
    if (this.cfg.authType === "datacenter") return { Authorization: `Bearer ${this.cfg.token}` };
    return { Authorization: `Basic ${Buffer.from(`${this.cfg.email}:${this.cfg.token}`).toString("base64")}` };
  }

  async request<T = any>(path: string, params?: Record<string, string | number | undefined>, init?: { method: "POST"; body: unknown }): Promise<T> {
    const url = new URL(this.cfg.baseUrl + path);
    for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    let res: Response;
    try {
      res = await fetch(url, {
        method: init?.method ?? "GET",
        headers: {
          ...this.authHeaders(),
          Accept: "application/json",
          ...(init ? { "Content-Type": "application/json", "X-Atlassian-Token": "no-check" } : {}),
        },
        body: init ? JSON.stringify(init.body) : undefined,
        cache: "no-store",
        redirect: "manual", // an SSO proxy answers an invalid session with a 3xx to its login page
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new AppError(`Jira is not reachable (${url.host}): ${(err as Error).message}`, 502);
    }
    if (res.status === 0 || res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      const hint =
        this.cfg.authType === "crowd"
          ? "The Crowd SSO session cookie is missing, expired or invalid – copy a fresh crowd.token_key from your browser."
          : "An SSO proxy redirected the API request to a login page – token-based API access may be blocked here.";
      throw new AppError(`Jira authentication failed (SSO redirect). ${hint}`, 401);
    }
    if (!res.ok) {
      let detail = "";
      try {
        const body = await res.json();
        detail = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].join("; ") || body.message || "";
      } catch {
        /* ignore */
      }
      if (res.status === 401) throw new AppError(`Jira authentication failed (401). ${detail}`.trim(), 401);
      if (res.status === 403) throw new AppError(`Jira access denied (403). ${detail}`.trim(), 403);
      throw new AppError(`Jira request failed: ${res.status} ${res.statusText} ${detail}`.trim(), res.status === 404 ? 404 : 502);
    }
    if (res.status === 204) return undefined as T;
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("json")) {
      // Typical for SSO / reverse proxies that redirect API calls to a login page.
      throw new AppError(
        `Jira returned ${contentType || "a non-JSON response"} instead of JSON (${res.url}). ` +
          "Check the base URL (incl. context path such as /jira) and whether an SSO proxy blocks token-based API access.",
        502,
      );
    }
    return (await res.json()) as T;
  }

  async myself(): Promise<{ displayName: string; email: string | null }> {
    const me = await this.request("/rest/api/2/myself");
    return { displayName: me.displayName ?? me.name, email: me.emailAddress ?? null };
  }

  async listBoards(query?: string): Promise<JiraBoard[]> {
    const boards: JiraBoard[] = [];
    let startAt = 0;
    for (let page = 0; page < 10; page++) {
      const res = await this.request("/rest/agile/1.0/board", { startAt, maxResults: 50, name: query || undefined });
      for (const b of res.values ?? []) {
        boards.push({ id: b.id, name: b.name, type: b.type, projectKey: b.location?.projectKey ?? null });
      }
      if (res.isLast || !res.values?.length) break;
      startAt += res.values.length;
    }
    return boards;
  }

  async getBoard(boardId: number): Promise<{ id: number; name: string; type: string }> {
    const b = await this.request(`/rest/agile/1.0/board/${boardId}`);
    return { id: b.id, name: b.name, type: b.type };
  }

  private async paginateIssues(path: string, extra?: Record<string, string | undefined>): Promise<{ issues: TicketSummary[]; truncated: boolean }> {
    const issues: TicketSummary[] = [];
    let startAt = 0;
    while (issues.length < MAX_ISSUES_PER_GROUP) {
      const res = await this.request(path, { startAt, maxResults: 100, fields: LIST_FIELDS, ...extra });
      const batch: any[] = res.issues ?? [];
      for (const i of batch) {
        if (i.fields?.issuetype?.subtask) continue;
        issues.push(toSummary(i));
      }
      startAt += batch.length;
      if (!batch.length || startAt >= (res.total ?? 0)) return { issues, truncated: false };
    }
    return { issues, truncated: true };
  }

  async listSprints(boardId: number): Promise<any[]> {
    const sprints: any[] = [];
    let startAt = 0;
    for (let page = 0; page < 20; page++) {
      const res = await this.request(`/rest/agile/1.0/board/${boardId}/sprint`, {
        startAt,
        maxResults: 50,
        state: "active,future,closed",
      });
      sprints.push(...(res.values ?? []));
      if (res.isLast || !res.values?.length) break;
      startAt += res.values.length;
    }
    return sprints;
  }

  async getBoardTickets(boardId: number | null | undefined, opts: { onlyMine?: boolean } = {}): Promise<BoardTickets> {
    const id = boardId;
    if (!id) throw new ConfigError("No Jira board selected for this project. Choose a board under Projects.");
    const board = await this.getBoard(id);
    const groups: TicketGroup[] = [];
    // The agile endpoints combine this JQL with the board filter. currentUser() = the authenticated account.
    const filter = { jql: opts.onlyMine ? "assignee = currentUser()" : undefined };

    if (board.type === "scrum") {
      const sprints = await this.listSprints(id);
      const active = sprints.filter((s) => s.state === "active");
      const future = sprints.filter((s) => s.state === "future");
      const closed = sprints
        .filter((s) => s.state === "closed")
        .sort((a, b) => String(b.completeDate ?? b.endDate ?? "").localeCompare(String(a.completeDate ?? a.endDate ?? "")))
        .slice(0, MAX_CLOSED_SPRINTS);

      const ordered = [
        ...active.map((s) => ({ s, kind: "active" as const })),
        ...future.map((s) => ({ s, kind: "future" as const })),
        ...closed.map((s) => ({ s, kind: "closed" as const })),
      ];
      const sprintGroups = await mapLimit(ordered, 4, async ({ s, kind }) => {
        const { issues, truncated } = await this.paginateIssues(`/rest/agile/1.0/board/${id}/sprint/${s.id}/issue`, filter);
        return {
          id: `sprint-${s.id}`,
          kind,
          name: s.name,
          startDate: s.startDate ?? null,
          endDate: s.endDate ?? null,
          issues,
          truncated,
        } satisfies TicketGroup;
      });
      const backlog = await this.paginateIssues(`/rest/agile/1.0/board/${id}/backlog`, filter);
      // With the "only mine" filter, empty future / closed sprints are just noise.
      const visible = (g: TicketGroup) => !opts.onlyMine || g.kind === "active" || g.issues.length > 0;
      groups.push(...sprintGroups.filter((g) => g.kind !== "closed" && visible(g)));
      groups.push({ id: "backlog", kind: "backlog", name: "Backlog", startDate: null, endDate: null, ...backlog });
      groups.push(...sprintGroups.filter((g) => g.kind === "closed" && visible(g)));
    } else {
      // Kanban / simple boards have no sprints – show the board issues (and backlog if enabled).
      let backlogKeys = new Set<string>();
      try {
        const backlog = await this.paginateIssues(`/rest/agile/1.0/board/${id}/backlog`, filter);
        if (backlog.issues.length) {
          backlogKeys = new Set(backlog.issues.map((i) => i.key));
          groups.push({ id: "backlog", kind: "backlog", name: "Backlog", startDate: null, endDate: null, ...backlog });
        }
      } catch {
        /* backlog not enabled on this board */
      }
      const all = await this.paginateIssues(`/rest/agile/1.0/board/${id}/issue`, filter);
      groups.unshift({
        id: "board",
        kind: "board",
        name: "Board",
        startDate: null,
        endDate: null,
        issues: all.issues.filter((i) => !backlogKeys.has(i.key)),
        truncated: all.truncated,
      });
    }

    return { board, tracker: "jira", groups, onlyMine: !!opts.onlyMine, loadedAt: new Date().toISOString() };
  }

  /** Current status of an issue (name + category: new | indeterminate | done). */
  async getIssueStatus(key: string): Promise<{ name: string; category: string }> {
    const issue = await this.request(`/rest/api/2/issue/${encodeURIComponent(key)}`, { fields: "status" });
    return { name: issue.fields?.status?.name ?? "", category: issue.fields?.status?.statusCategory?.key ?? "" };
  }

  /** Transitions the issue into the first status whose name is in `names` (case-insensitive); null = no such transition is available. */
  async transitionTo(key: string, names: string[]): Promise<{ id: string; to: string } | null> {
    const wanted = names.map((n) => n.toLowerCase());
    const res = await this.request<{ transitions: { id: string; name: string; to?: { name: string } }[] }>(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions`);
    // Prefer the order of `names`; match the target status first, then the transition's own name.
    for (const w of wanted) {
      const t = res.transitions.find((x) => (x.to?.name ?? "").toLowerCase() === w) ?? res.transitions.find((x) => x.name.toLowerCase() === w);
      if (t) {
        await this.request(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, undefined, { method: "POST", body: { transition: { id: t.id } } });
        return { id: t.id, to: t.to?.name ?? t.name };
      }
    }
    return null;
  }

  async getIssue(key: string): Promise<TicketDetail> {
    const issue = await this.request(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
      expand: "names",
      fields: "*navigable,comment",
    });
    const f = issue.fields ?? {};
    const names: Record<string, string> = issue.names ?? {};

    // Acceptance criteria: configured custom field, else auto-detect by field name.
    let acField: string | null = this.cfg.acceptanceField;
    if (!acField) {
      acField =
        Object.entries(names).find(
          ([id, name]) => /acceptance criteria|akzeptanzkriterien|abnahmekriterien/i.test(name) && hasValue(f[id]),
        )?.[0] ?? null;
    }
    const acRaw = acField ? f[acField] : null;
    const acceptanceCriteria = hasValue(acRaw) ? jiraWikiToMarkdown(fieldToString(acRaw)) : null;

    // Sprint (custom field, auto-detect by name). On Jira Server/DC this is the last entry,
    // either an object with .name or a GreenHopper toString like "...[...,name=Sprint 5,...]".
    const sprintField = Object.entries(names).find(([, n]) => n === "Sprint")?.[0];
    const sprintVal = sprintField ? f[sprintField] : null;
    const sprint = Array.isArray(sprintVal) && sprintVal.length ? sprintName(sprintVal[sprintVal.length - 1]) : null;

    const comments: any[] = f.comment?.comments ?? [];
    return {
      ...toSummary(issue),
      tracker: "jira",
      url: `${this.cfg.baseUrl}/browse/${issue.key}`,
      description: jiraWikiToMarkdown(fieldToString(f.description)),
      acceptanceCriteria,
      acceptanceCriteriaField: acField ? (names[acField] ?? acField) : null,
      labels: f.labels ?? [],
      components: (f.components ?? []).map((c: any) => c.name),
      reporter: f.reporter?.displayName ?? null,
      created: f.created ?? null,
      parent: f.parent
        ? { key: f.parent.key, summary: f.parent.fields?.summary ?? "", issueType: f.parent.fields?.issuetype?.name ?? "" }
        : null,
      subtasks: (f.subtasks ?? []).map((s: any) => ({
        key: s.key,
        summary: s.fields?.summary ?? "",
        status: s.fields?.status?.name ?? "",
      })),
      links: (f.issuelinks ?? []).map((l: any) => {
        const other = l.outwardIssue ?? l.inwardIssue;
        return {
          type: l.type?.name ?? "",
          direction: l.outwardIssue ? (l.type?.outward ?? "relates to") : (l.type?.inward ?? "relates to"),
          key: other?.key ?? "",
          summary: other?.fields?.summary ?? "",
          status: other?.fields?.status?.name ?? "",
        };
      }),
      comments: comments.slice(-10).map((c) => ({
        author: c.author?.displayName ?? "",
        created: c.created ?? "",
        body: jiraWikiToMarkdown(fieldToString(c.body)),
      })),
      sprint,
      fixVersions: (f.fixVersions ?? []).map((v: any) => v.name),
    };
  }
}

function sprintName(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === "object" && typeof (v as any).name === "string") return (v as any).name;
  const s = String(v);
  return s.match(/,name=([^,]+),/)?.[1]?.trim() ?? (s.includes("@") ? null : s);
}

function hasValue(v: unknown): boolean {
  if (v == null) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

function fieldToString(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(fieldToString).join("\n");
  if (typeof v === "object") {
    const o = v as any;
    if (o.type === "doc") return adfToText(o).trim();
    if (typeof o.value === "string") return o.value;
    if (typeof o.name === "string") return o.name;
  }
  return String(v);
}

function toSummary(i: any): TicketSummary {
  const f = i.fields ?? {};
  return {
    id: String(i.id),
    key: i.key,
    summary: f.summary ?? "",
    status: f.status?.name ?? "",
    statusCategory: f.status?.statusCategory?.key ?? "",
    issueType: f.issuetype?.name ?? "",
    issueTypeIconUrl: f.issuetype?.iconUrl ?? null,
    priority: f.priority?.name ?? null,
    assignee: f.assignee?.displayName ?? null,
    updated: f.updated ?? null,
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Plain-text rendering of a ticket, used as agent context. */
export function ticketToPromptText(t: TicketDetail): string {
  const parts = [
    `# ${t.key}: ${t.summary}`,
    `Source: ${t.tracker === "github" ? "GitHub issue" : "Jira ticket"}${t.repository ? ` in ${t.repository}` : ""}`,
    `Type: ${t.issueType} | Status: ${t.status}${t.priority ? ` | Priority: ${t.priority}` : ""}${t.sprint ? ` | ${t.tracker === "github" ? "Iteration" : "Sprint"}: ${t.sprint}` : ""}`,
    t.assignee ? `Assignee: ${t.assignee}` : "",
    t.labels.length ? `Labels: ${t.labels.join(", ")}` : "",
    t.components.length ? `Components: ${t.components.join(", ")}` : "",
    t.fixVersions.length ? `${t.tracker === "github" ? "Milestone" : "Fix versions"}: ${t.fixVersions.join(", ")}` : "",
    t.parent ? `Parent: ${t.parent.key} (${t.parent.issueType}) – ${t.parent.summary}` : "",
    `URL: ${t.url}`,
    "",
    "## Description",
    t.description || "_(no description)_",
    "",
    "## Acceptance Criteria",
    t.acceptanceCriteria || "_(no dedicated acceptance criteria field – check the description)_",
  ];
  if (t.subtasks.length) {
    parts.push("", t.tracker === "github" ? "## Sub-issues" : "## Sub-tasks", ...t.subtasks.map((s) => `- ${s.key} [${s.status}] ${s.summary}`));
  }
  if (t.links.length) {
    parts.push("", "## Linked issues", ...t.links.map((l) => `- ${l.direction} ${l.key} [${l.status}] ${l.summary}`));
  }
  if (t.comments.length) {
    parts.push("", "## Recent comments", ...t.comments.map((c) => `### ${c.author} (${c.created.slice(0, 10)})\n${c.body}`));
  }
  return parts.filter((p, idx, arr) => p !== "" || arr[idx - 1] !== "").join("\n");
}
