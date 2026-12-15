import "server-only";
import { Octokit } from "@octokit/rest";
import { AppError, ConfigError, RateLimitError, retryAtFrom } from "@/lib/errors";
import { getGithubConfig, getJiraSyncConfig, type GithubConfig } from "@/lib/settings";
import { currentWorkspace } from "@/lib/workspace-context";
import type { BoardTickets, TicketDetail, TicketGroup, TicketSummary } from "@/lib/jira/types";
import { GITHUB_DRAFT_PREFIX, githubIssueKey, githubKeyPrefix, type GithubProjectInfo } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * GitHub Projects (v2) as ticket source: the project's issues (and draft issues) are the tickets, its "Status" field is the ticket
 * status the pipeline moves, an iteration field (if any) groups them like Jira sprints. Everything goes through the GraphQL API;
 * the token needs the `project` scope (classic PAT; `read:project` for read-only) or the Projects permission (fine-grained / app).
 */

const ITEM_PAGES = 10; // × 100 items
const MAX_CLOSED_ITERATIONS = 5;
const SNAPSHOT_TTL_MS = 30_000;
const STALE_INDEX_MS = 10 * 60_000;

interface Iteration {
  id: string;
  title: string;
  startDate: string;
  duration: number;
}

interface ProjectMeta {
  id: string;
  title: string;
  number: number;
  url: string;
  owner: string;
  viewer: string;
  status: { id: string; name: string; options: { id: string; name: string }[] } | null;
  iteration: { id: string; name: string; iterations: Iteration[]; completed: Iteration[] } | null;
  priority: { id: string; name: string } | null;
}

interface Item {
  itemId: string;
  key: string;
  draft: boolean;
  /** Node id of the issue / draft issue. */
  contentId: string;
  repository: string | null;
  number: number | null;
  title: string;
  url: string | null;
  closed: boolean;
  updatedAt: string | null;
  assignees: { login: string; name: string | null }[];
  status: string | null;
  iteration: Iteration | null;
  priority: string | null;
}

interface Snapshot {
  meta: ProjectMeta;
  items: Item[];
  truncated: boolean;
  at: number;
}

interface IssueRef {
  repository: string;
  number: number;
}

const g = globalThis as {
  __spechubGhProjects?: Map<string, Snapshot>;
  __spechubGhKeys?: Map<string, IssueRef>;
};
const snapshots: Map<string, Snapshot> = (g.__spechubGhProjects ??= new Map());
/** Ticket key → issue, for keys seen anywhere (project items, parents, sub-issues) – keys are not reversible (my-app → MY_APP). */
const knownKeys: Map<string, IssueRef> = (g.__spechubGhKeys ??= new Map());
const keyOf = (key: string) => `${currentWorkspace()}:${key.toUpperCase()}`;
const remember = (repository: string, number: number) => {
  const key = githubIssueKey(repository, number);
  knownKeys.set(keyOf(key), { repository, number });
  return key;
};

/** "In progress" = "In Progress", "Todo" = "To Do". */
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const DONE_WORDS = new Set(["done", "closed", "resolved", "complete", "completed", "shipped", "released", "merged"]);
const NEW_WORDS = new Set(["todo", "backlog", "new", "open", "ready", "triage", "icebox", "inbox", "planned", "nostatus"]);

function webBase(apiUrl: string): string {
  const u = apiUrl.replace(/\/+$/, "");
  if (/^https:\/\/api\.github\.com$/i.test(u)) return "https://github.com";
  return u.replace(/\/api\/v3$/i, "");
}

const FIELD_VALUES = `fieldValues(first: 30) { nodes {
  ... on ProjectV2ItemFieldSingleSelectValue { name optionId field { ... on ProjectV2FieldCommon { id name } } }
  ... on ProjectV2ItemFieldIterationValue { iterationId title startDate duration field { ... on ProjectV2FieldCommon { id name } } }
} }`;

// No owner { login }: an organization's login needs the read:org scope – the owner is taken from the project URL instead.
const PROJECT_FIELDS = `id title number url closed shortDescription`;

/** Owner login from a project URL (…/users/<login>/projects/<n> or …/orgs/<login>/projects/<n>). */
const ownerOf = (url: string | null | undefined) => url?.match(/\/(?:orgs|users)\/([^/]+)\/projects\//i)?.[1] ?? "";

export class GithubProjectTracker {
  readonly kind = "github" as const;
  private octokit: Octokit;
  private web: string;

  constructor(
    private cfg: GithubConfig,
    /** Node id of the GitHub Project; null = only usable for listing projects. */
    private projectId: string | null,
    /** GitHub repositories of the SpecHub project – resolve keys of issues that are not on the board (yet). */
    private repositories: string[] = [],
  ) {
    this.octokit = new Octokit({ auth: cfg.token, baseUrl: cfg.apiUrl, userAgent: "spechub-poc" });
    this.web = webBase(cfg.apiUrl);
  }

  static async create(projectId: string | null, repositories: string[] = [], overrides?: Partial<GithubConfig>) {
    return new GithubProjectTracker(await getGithubConfig(overrides), projectId, repositories);
  }

  private requireProject(): string {
    if (!this.projectId) throw new ConfigError("No GitHub Project selected for this project. Choose one under Projects.");
    return this.projectId;
  }

  private async gql<T = any>(query: string, variables: Record<string, unknown>, what: string): Promise<T> {
    try {
      return (await this.octokit.graphql(query, variables)) as T;
    } catch (err) {
      throw graphqlError(err, what);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Projects                                                         */
  /* ---------------------------------------------------------------- */

  /**
   * Projects of the token's user and of its organizations. The organizations are optional: listing them needs the `read:org`
   * scope (and SSO authorisation per organization) – without it only the user's own projects are listed and `warnings` says why.
   */
  async listProjects(): Promise<{ projects: GithubProjectInfo[]; warnings: string[] }> {
    const order = `orderBy: { field: UPDATED_AT, direction: DESC }`;
    const own = await this.gql(`query { viewer { login projectsV2(first: 50, ${order}) { nodes { ${PROJECT_FIELDS} } } } }`, {}, "listing GitHub Projects");
    const warnings: string[] = [];
    let orgNodes: any[] = [];
    try {
      const data: any = await this.octokit.graphql(`query { viewer { organizations(first: 50) { nodes { login projectsV2(first: 50, ${order}) { nodes { ${PROJECT_FIELDS} } } } } } }`);
      orgNodes = data?.viewer?.organizations?.nodes ?? [];
    } catch (err) {
      // Partial data: e.g. an organization with SAML SSO the token is not authorised for.
      orgNodes = (err as { data?: any }).data?.viewer?.organizations?.nodes ?? [];
      const messages = ((err as { errors?: { message?: string }[] }).errors ?? []).map((e) => e.message ?? "");
      if (messages.some((m) => /read:org/.test(m)))
        warnings.push("Projects of your organizations are not listed – the token lacks the read:org scope. Paste an organization project's URL below, or add read:org to the token.");
      else warnings.push(...messages.filter(Boolean));
    }
    const nodes = [...(own.viewer?.projectsV2?.nodes ?? []), ...orgNodes.flatMap((o: any) => o?.projectsV2?.nodes ?? [])];
    const seen = new Set<string>();
    const projects = nodes
      .filter((p: any) => p?.id && !seen.has(p.id) && seen.add(p.id))
      .map(toProjectInfo)
      .sort((a, b) => Number(a.closed) - Number(b.closed));
    return { projects, warnings: [...new Set(warnings)] };
  }

  /** A project by its URL: https://github.com/orgs/<org>/projects/<n> or https://github.com/users/<user>/projects/<n>. */
  async projectByUrl(url: string): Promise<GithubProjectInfo> {
    const m = url.trim().match(/\/(orgs|users)\/([^/]+)\/projects\/(\d+)/i);
    if (!m) throw new AppError("Expected a project URL such as https://github.com/orgs/acme/projects/5 or https://github.com/users/me/projects/2.");
    const [, kind, login, number] = m;
    const owner = kind.toLowerCase() === "orgs" ? "organization" : "user";
    const data = await this.gql(`query($login: String!, $number: Int!) { ${owner}(login: $login) { projectV2(number: $number) { ${PROJECT_FIELDS} } } }`, { login, number: Number(number) }, "reading the GitHub Project");
    const p = data?.[owner]?.projectV2;
    if (!p) throw new AppError(`GitHub Project ${login}/${number} not found (or the token cannot see it).`, 404);
    return toProjectInfo(p);
  }

  async whoami(): Promise<string> {
    const data = await this.gql(`query { viewer { login } }`, {}, "authenticating");
    return data.viewer.login;
  }

  /* ---------------------------------------------------------------- */
  /* Board                                                            */
  /* ---------------------------------------------------------------- */

  private async loadMeta(): Promise<ProjectMeta> {
    const id = this.requireProject();
    const data = await this.gql(
      `query($id: ID!) {
        viewer { login }
        node(id: $id) { ... on ProjectV2 { ${PROJECT_FIELDS}
          fields(first: 50) { nodes {
            ... on ProjectV2SingleSelectField { id name options { id name } }
            ... on ProjectV2IterationField { id name configuration { iterations { id title startDate duration } completedIterations { id title startDate duration } } }
          } }
        } }
      }`,
      { id },
      "reading the GitHub Project",
    );
    const p = data?.node;
    if (!p?.id) throw new AppError("The GitHub Project was not found – it may have been deleted, or the token cannot see it (scope `project` / `read:project`).", 404);
    const fields: any[] = (p.fields?.nodes ?? []).filter(Boolean);
    const single = fields.filter((f) => Array.isArray(f.options));
    const status = single.find((f) => norm(f.name) === "status") ?? null;
    const priority = single.find((f) => norm(f.name) === "priority") ?? null;
    const iter = fields.find((f) => f.configuration) ?? null;
    return {
      id: p.id,
      title: p.title,
      number: p.number,
      url: p.url,
      owner: ownerOf(p.url),
      viewer: data.viewer?.login ?? "",
      status: status ? { id: status.id, name: status.name, options: status.options } : null,
      iteration: iter ? { id: iter.id, name: iter.name, iterations: iter.configuration.iterations ?? [], completed: iter.configuration.completedIterations ?? [] } : null,
      priority: priority ? { id: priority.id, name: priority.name } : null,
    };
  }

  private toItem(meta: ProjectMeta, node: any): Item | null {
    const c = node?.content;
    if (!node || node.isArchived || !c || node.type === "PULL_REQUEST" || node.type === "REDACTED") return null;
    const draft = node.type === "DRAFT_ISSUE";
    if (!draft && typeof c.number !== "number") return null;
    const values: any[] = (node.fieldValues?.nodes ?? []).filter(Boolean);
    const valueOf = (fieldId: string | undefined) => (fieldId ? values.find((v) => v.field?.id === fieldId) : undefined);
    const status = valueOf(meta.status?.id)?.name ?? null;
    const it = valueOf(meta.iteration?.id);
    const repository = draft ? null : (c.repository?.nameWithOwner ?? null);
    return {
      itemId: node.id,
      key: draft ? `${GITHUB_DRAFT_PREFIX}-${node.databaseId}` : remember(repository ?? "", c.number),
      draft,
      contentId: c.id,
      repository,
      number: draft ? null : c.number,
      title: c.title ?? "",
      url: draft ? null : (c.url ?? null),
      closed: !draft && c.state === "CLOSED",
      updatedAt: c.updatedAt ?? null,
      assignees: (c.assignees?.nodes ?? []).filter(Boolean).map((a: any) => ({ login: a.login, name: a.name || null })),
      status,
      iteration: it?.iterationId ? { id: it.iterationId, title: it.title, startDate: it.startDate, duration: it.duration } : null,
      priority: valueOf(meta.priority?.id)?.name ?? null,
    };
  }

  private async loadSnapshot(): Promise<Snapshot> {
    const meta = await this.loadMeta();
    const items: Item[] = [];
    let after: string | null = null;
    let truncated = true;
    for (let page = 0; page < ITEM_PAGES; page++) {
      const data: any = await this.gql(
        `query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { items(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id databaseId isArchived type
            content {
              ... on Issue { id number title state url updatedAt repository { nameWithOwner } assignees(first: 10) { nodes { login name } } }
              ... on DraftIssue { id title updatedAt assignees(first: 10) { nodes { login name } } }
            }
            ${FIELD_VALUES}
          }
        } } } }`,
        { id: meta.id, after },
        "loading the items of the GitHub Project",
      );
      const conn = data?.node?.items;
      for (const n of conn?.nodes ?? []) {
        const item = this.toItem(meta, n);
        if (item) items.push(item);
      }
      if (!conn?.pageInfo?.hasNextPage) {
        truncated = false;
        break;
      }
      after = conn.pageInfo.endCursor;
    }
    const snap = { meta, items, truncated, at: Date.now() };
    snapshots.set(`${currentWorkspace()}:${meta.id}`, snap);
    return snap;
  }

  /** Board items, cached briefly (maxAge) – ticket lookups accept an older copy and reload on a miss. */
  private async snapshot(maxAge = SNAPSHOT_TTL_MS): Promise<Snapshot> {
    const hit = snapshots.get(`${currentWorkspace()}:${this.requireProject()}`);
    if (hit && Date.now() - hit.at < maxAge) return hit;
    return this.loadSnapshot();
  }

  private forget() {
    if (this.projectId) snapshots.delete(`${currentWorkspace()}:${this.projectId}`);
  }

  private syncCfg: ReturnType<typeof getJiraSyncConfig> | null = null;

  private async statusCategory(item: Pick<Item, "closed" | "status">): Promise<string> {
    if (item.closed) return "done";
    if (!item.status) return "new";
    const cfg = await (this.syncCfg ??= getJiraSyncConfig());
    const n = norm(item.status);
    if (DONE_WORDS.has(n) || cfg.done.some((d) => norm(d) === n)) return "done";
    if (NEW_WORDS.has(n) || cfg.todo.some((d) => norm(d) === n)) return "new";
    return "indeterminate";
  }

  private async toSummary(item: Item): Promise<TicketSummary> {
    return {
      id: item.contentId,
      key: item.key,
      summary: item.title,
      status: item.status ?? (item.closed ? "Closed" : "No status"),
      statusCategory: await this.statusCategory(item),
      issueType: item.draft ? "Draft" : "Issue",
      issueTypeIconUrl: null,
      priority: item.priority,
      assignee: item.assignees.map((a) => a.name ?? a.login).join(", ") || null,
      updated: item.updatedAt,
    };
  }

  async getBoardTickets(opts: { onlyMine?: boolean } = {}): Promise<BoardTickets> {
    const snap = await this.snapshot();
    const { meta } = snap;
    const mine = (i: Item) => !opts.onlyMine || i.assignees.some((a) => a.login.toLowerCase() === meta.viewer.toLowerCase());
    const items = snap.items.filter(mine);
    const summaries = new Map<Item, TicketSummary>();
    for (const i of items) summaries.set(i, await this.toSummary(i));
    const group = (id: string, kind: TicketGroup["kind"], name: string, list: Item[], dates?: Iteration): TicketGroup => ({
      id,
      kind,
      name,
      startDate: dates?.startDate ?? null,
      endDate: dates ? endOf(dates) : null,
      issues: list.map((i) => summaries.get(i)!),
      truncated: snap.truncated,
    });

    const groups: TicketGroup[] = [];
    if (meta.iteration) {
      // Iterations work like Jira sprints: current → upcoming → no iteration (backlog) → recently completed.
      const today = new Date().toISOString().slice(0, 10);
      const all = [...meta.iteration.iterations, ...meta.iteration.completed];
      const byIteration = new Map<string, Item[]>();
      const backlog: Item[] = [];
      for (const i of items) {
        if (!i.iteration) backlog.push(i);
        else byIteration.set(i.iteration.id, [...(byIteration.get(i.iteration.id) ?? []), i]);
        if (i.iteration && !all.some((x) => x.id === i.iteration!.id)) all.push(i.iteration);
      }
      const state = (it: Iteration) => (endOf(it) <= today ? "closed" : it.startDate <= today ? "active" : "future");
      const visible = (it: Iteration) => !opts.onlyMine || state(it) === "active" || (byIteration.get(it.id)?.length ?? 0) > 0;
      const sorted = [...new Map(all.map((it) => [it.id, it])).values()].sort((a, b) => a.startDate.localeCompare(b.startDate));
      for (const it of sorted.filter((x) => state(x) === "active")) groups.push(group(`iteration-${it.id}`, "active", it.title, byIteration.get(it.id) ?? [], it));
      for (const it of sorted.filter((x) => state(x) === "future" && visible(x))) groups.push(group(`iteration-${it.id}`, "future", it.title, byIteration.get(it.id) ?? [], it));
      groups.push(group("backlog", "backlog", "No iteration", backlog));
      const closed = sorted.filter((x) => state(x) === "closed" && visible(x)).reverse().slice(0, MAX_CLOSED_ITERATIONS);
      for (const it of closed) groups.push(group(`iteration-${it.id}`, "closed", it.title, byIteration.get(it.id) ?? [], it));
    } else {
      // No iterations: the board is the project; items in a "Backlog" status column form the backlog.
      const isBacklog = (i: Item) => !!i.status && norm(i.status) === "backlog";
      groups.push(group("board", "board", "Board", items.filter((i) => !isBacklog(i))));
      const backlog = items.filter(isBacklog);
      if (backlog.length) groups.push(group("backlog", "backlog", "Backlog", backlog));
    }
    return {
      board: { id: meta.number, name: meta.title, type: "github", url: meta.url },
      tracker: "github",
      groups,
      onlyMine: !!opts.onlyMine,
      loadedAt: new Date(snap.at).toISOString(),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Tickets                                                          */
  /* ---------------------------------------------------------------- */

  /** The project item of a key (reloads the board once when the key is not on the cached copy). */
  private async findItem(key: string): Promise<Item | null> {
    const k = key.toUpperCase();
    let snap = await this.snapshot(STALE_INDEX_MS);
    let item = snap.items.find((i) => i.key === k);
    if (!item && Date.now() - snap.at > 5_000) {
      snap = await this.loadSnapshot();
      item = snap.items.find((i) => i.key === k);
    }
    return item ?? null;
  }

  /** owner/repo#12 or a ticket key (MY_APP-12) → the issue. */
  private async resolveIssue(key: string): Promise<IssueRef | null> {
    const direct = key.trim().match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
    if (direct) return { repository: direct[1], number: Number(direct[2]) };
    const m = key.trim().match(/^([A-Za-z][A-Za-z0-9_]*)-(\d+)$/);
    if (!m) return null;
    const known = knownKeys.get(keyOf(key));
    if (known) return known;
    if (this.projectId) {
      const item = await this.findItem(key);
      if (item?.repository && item.number) return { repository: item.repository, number: item.number };
    }
    // Not on the board: an issue of one of the project's repositories.
    const prefix = m[1].toUpperCase();
    const repo = this.repositories.find((r) => githubKeyPrefix(r) === prefix);
    return repo ? { repository: repo, number: Number(m[2]) } : null;
  }

  browseUrl(key: string): string | null {
    const k = key.toUpperCase();
    const snap = this.projectId ? snapshots.get(`${currentWorkspace()}:${this.projectId}`) : undefined;
    const item = snap?.items.find((i) => i.key === k);
    if (item) return item.url ?? `${snap!.meta.url}?pane=issue&itemId=${encodeURIComponent(k.slice(GITHUB_DRAFT_PREFIX.length + 1))}`;
    const known = knownKeys.get(keyOf(k));
    if (known) return `${this.web}/${known.repository}/issues/${known.number}`;
    const m = k.match(/^([A-Z][A-Z0-9_]*)-(\d+)$/);
    const repo = m && this.repositories.find((r) => githubKeyPrefix(r) === m[1]);
    return repo ? `${this.web}/${repo}/issues/${m![2]}` : null;
  }

  async getIssueStatus(key: string): Promise<{ name: string; category: string }> {
    const item = await this.requireItem(key);
    const data = await this.gql(
      `query($id: ID!) { node(id: $id) { ... on ProjectV2Item { content { ... on Issue { state } } ${FIELD_VALUES} } } }`,
      { id: item.itemId },
      `reading the status of ${key}`,
    );
    const meta = (await this.snapshot(STALE_INDEX_MS)).meta;
    const values: any[] = data?.node?.fieldValues?.nodes ?? [];
    const status = values.find((v) => v?.field?.id && v.field.id === meta.status?.id)?.name ?? null;
    const closed = data?.node?.content?.state === "CLOSED";
    return { name: status ?? (closed ? "Closed" : "No status"), category: await this.statusCategory({ closed, status }) };
  }

  private async requireItem(key: string): Promise<Item> {
    const item = await this.findItem(key);
    if (!item) throw new AppError(`${key} is not an item of the GitHub Project – add the issue to the project to sync its status.`, 404);
    return item;
  }

  /**
   * Sets the project's Status field to the first option named in `names` ("In progress" = "In Progress", "Todo" = "To Do");
   * null = the field has no such option. A closed issue that is moved back to an open status is reopened.
   */
  async transitionTo(key: string, names: string[]): Promise<{ id: string; to: string } | null> {
    const item = await this.requireItem(key);
    const { meta } = await this.snapshot(STALE_INDEX_MS);
    if (!meta.status) throw new AppError(`The GitHub Project “${meta.title}” has no Status field.`, 422);
    let option: { id: string; name: string } | undefined;
    for (const n of names) {
      option = meta.status.options.find((o) => norm(o.name) === norm(n));
      if (option) break;
    }
    if (!option) return null;
    await this.gql(
      `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
        updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { projectV2Item { id } }
      }`,
      { project: meta.id, item: item.itemId, field: meta.status.id, option: option.id },
      `moving ${key} to “${option.name}”`,
    );
    if (item.closed && (await this.statusCategory({ closed: false, status: option.name })) !== "done") {
      await this.gql(`mutation($id: ID!) { reopenIssue(input: { issueId: $id }) { issue { id } } }`, { id: item.contentId }, `reopening ${key}`);
    }
    this.forget();
    return { id: option.id, to: option.name };
  }

  async getIssue(key: string): Promise<TicketDetail> {
    const k = key.toUpperCase();
    if (k.startsWith(`${GITHUB_DRAFT_PREFIX}-`)) return this.getDraft(k);
    const ref = await this.resolveIssue(key);
    if (!ref) throw new AppError(`GitHub issue ${key} not found – it is neither on the GitHub Project nor an issue of the project's repositories.`, 404);
    const [owner, name] = ref.repository.split("/");
    const base = `id number title body state url createdAt updatedAt
      author { login ... on User { name } }
      assignees(first: 10) { nodes { login name } }
      labels(first: 30) { nodes { name } }
      milestone { title }
      repository { nameWithOwner }
      comments(last: 10) { nodes { author { login ... on User { name } } createdAt body } }
      projectItems(first: 20) { nodes { id project { id } ${FIELD_VALUES} } }`;
    // Newer schema (sub-issues, issue types, closing pull requests) – not on every GitHub Enterprise Server.
    const extra = `parent { number title state repository { nameWithOwner } }
      subIssues(first: 50) { nodes { number title state repository { nameWithOwner } } }
      issueType { name }
      closedByPullRequestsReferences(first: 10) { nodes { number title state repository { nameWithOwner } } }`;
    const run = (fields: string) =>
      this.gql(`query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { ${fields} } } }`, { owner, name, number: ref.number }, `reading issue ${ref.repository}#${ref.number}`);
    let data: any;
    try {
      data = await run(`${base}\n${extra}`);
    } catch (err) {
      if (!/doesn't exist on type|undefinedField|Field '.*' doesn't exist/i.test((err as Error).message)) throw err;
      data = await run(base);
    }
    const i = data?.repository?.issue;
    if (!i) throw new AppError(`GitHub issue ${ref.repository}#${ref.number} not found.`, 404);
    const repository = i.repository?.nameWithOwner ?? ref.repository;
    const ticketKey = remember(repository, i.number);

    // Status / iteration / priority of the issue on this project.
    const meta = this.projectId ? (await this.snapshot(STALE_INDEX_MS).catch(() => null))?.meta : null;
    const projectItem = meta ? (i.projectItems?.nodes ?? []).find((n: any) => n?.project?.id === meta.id) : null;
    const item = meta && projectItem ? this.toItem(meta, { ...projectItem, type: "ISSUE", content: { ...i, repository: { nameWithOwner: repository } } }) : null;
    const closed = i.state === "CLOSED";
    const status = item?.status ?? null;
    const { description, acceptanceCriteria } = splitAcceptanceCriteria(i.body ?? "");
    const ref2key = (n: any) => (n?.repository?.nameWithOwner ? remember(n.repository.nameWithOwner, n.number) : `#${n?.number}`);
    const state = (s: string) => (s === "CLOSED" ? "Closed" : s === "MERGED" ? "Merged" : "Open");
    const assignees: { login: string; name: string | null }[] = (i.assignees?.nodes ?? []).filter(Boolean);
    return {
      id: i.id,
      key: ticketKey,
      tracker: "github",
      summary: i.title ?? "",
      status: status ?? (closed ? "Closed" : "Open"),
      statusCategory: await this.statusCategory({ closed, status }),
      issueType: i.issueType?.name ?? "Issue",
      issueTypeIconUrl: null,
      priority: item?.priority ?? null,
      assignee: assignees.map((a) => a.name || a.login).join(", ") || null,
      updated: i.updatedAt ?? null,
      url: i.url,
      repository,
      description,
      acceptanceCriteria,
      acceptanceCriteriaField: acceptanceCriteria ? "section of the issue description" : null,
      labels: (i.labels?.nodes ?? []).map((l: any) => l.name),
      components: [],
      reporter: i.author?.name || i.author?.login || null,
      created: i.createdAt ?? null,
      parent: i.parent ? { key: ref2key(i.parent), summary: i.parent.title ?? "", issueType: "Issue" } : null,
      subtasks: (i.subIssues?.nodes ?? []).filter(Boolean).map((s: any) => ({ key: ref2key(s), summary: s.title ?? "", status: state(s.state) })),
      links: (i.closedByPullRequestsReferences?.nodes ?? []).filter(Boolean).map((p: any) => ({
        type: "Pull request",
        direction: "is closed by pull request",
        key: `${p.repository?.nameWithOwner ?? ""}#${p.number}`,
        summary: p.title ?? "",
        status: state(p.state),
      })),
      comments: (i.comments?.nodes ?? []).filter(Boolean).map((c: any) => ({ author: c.author?.name || c.author?.login || "", created: c.createdAt ?? "", body: c.body ?? "" })),
      sprint: item?.iteration?.title ?? null,
      fixVersions: i.milestone?.title ? [i.milestone.title] : [],
    };
  }

  private async getDraft(key: string): Promise<TicketDetail> {
    const item = await this.findItem(key);
    if (!item) throw new AppError(`Draft ${key} is not on the GitHub Project (converted to an issue or deleted?).`, 404);
    const data = await this.gql(
      `query($id: ID!) { node(id: $id) { ... on DraftIssue { title body createdAt updatedAt creator { login ... on User { name } } } } }`,
      { id: item.contentId },
      `reading draft ${key}`,
    );
    const d = data?.node ?? {};
    const { description, acceptanceCriteria } = splitAcceptanceCriteria(d.body ?? "");
    return {
      ...(await this.toSummary(item)),
      tracker: "github",
      url: this.browseUrl(key) ?? "",
      repository: null,
      description,
      acceptanceCriteria,
      acceptanceCriteriaField: acceptanceCriteria ? "section of the draft description" : null,
      labels: [],
      components: [],
      reporter: d.creator?.name || d.creator?.login || null,
      created: d.createdAt ?? null,
      parent: null,
      subtasks: [],
      links: [],
      comments: [],
      sprint: item.iteration?.title ?? null,
      fixVersions: [],
    };
  }
}

function toProjectInfo(p: any): GithubProjectInfo {
  return { id: p.id, title: p.title, number: p.number, url: p.url, owner: ownerOf(p.url), closed: !!p.closed, description: p.shortDescription || null };
}

/** Last day (exclusive) of an iteration as YYYY-MM-DD. */
function endOf(it: Iteration): string {
  const d = new Date(`${it.startDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (it.duration || 0));
  return d.toISOString().slice(0, 10);
}

/** A "## Acceptance criteria" / "### Akzeptanzkriterien" section of an issue body becomes the acceptance criteria. */
export function splitAcceptanceCriteria(body: string): { description: string; acceptanceCriteria: string | null } {
  const text = body.replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^\s{0,3}#{1,6}\s+(acceptance criteria|akzeptanzkriterien|abnahmekriterien|definition of done)\b/i.test(l));
  if (start < 0) return { description: text.trim(), acceptanceCriteria: null };
  const level = lines[start].trim().match(/^#+/)![0].length;
  let end = lines.length;
  for (let j = start + 1; j < lines.length; j++) {
    const h = lines[j].trim().match(/^(#{1,6})\s/);
    if (h && h[1].length <= level) {
      end = j;
      break;
    }
  }
  const ac = lines.slice(start + 1, end).join("\n").trim();
  if (!ac) return { description: text.trim(), acceptanceCriteria: null };
  return { description: [...lines.slice(0, start), ...lines.slice(end)].join("\n").trim(), acceptanceCriteria: ac };
}

function graphqlError(err: unknown, what: string): AppError {
  if (err instanceof AppError) return err;
  const e = err as { status?: number; message?: string; errors?: { type?: string; message?: string }[]; response?: { headers?: Record<string, string | undefined> } };
  const h = e?.response?.headers ?? {};
  const types = (e.errors ?? []).map((x) => x.type ?? "");
  const message = (e.errors ?? []).map((x) => x.message).filter(Boolean).join("; ") || e.message || String(err);
  if (types.includes("RATE_LIMITED") || ((e.status === 403 || e.status === 429) && /rate limit/i.test(message))) {
    const retryAt = retryAtFrom({ get: (n) => h[n] });
    return new RateLimitError(`GitHub rate limit reached while ${what} – try again after ${retryAt.toLocaleTimeString()}.`, retryAt);
  }
  if ((types.includes("INSUFFICIENT_SCOPES") || /scope/i.test(message)) && !/\['?project'?\]|read:project/.test(message) && /scopes?: \[/.test(message))
    return new AppError(`The GitHub token is missing a scope while ${what}: ${message}`, 403);
  if (types.includes("INSUFFICIENT_SCOPES") || /scope/i.test(message))
    return new AppError(`The GitHub token cannot access Projects while ${what}: it needs the \`project\` scope (classic token; \`read:project\` for read-only) or the Projects permission. ${message}`.trim(), 403);
  if (e.status === 401) return new AppError(`GitHub authentication failed while ${what} (401).`, 401);
  if (e.status === 403 || types.includes("FORBIDDEN")) return new AppError(`GitHub access denied while ${what}: ${message}`, 403);
  if (types.includes("NOT_FOUND") || e.status === 404) return new AppError(`GitHub resource not found while ${what}: ${message}`, 404);
  return new AppError(`GitHub error while ${what}: ${message}`, 502);
}
