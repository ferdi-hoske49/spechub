import "server-only";
import { AppError, RateLimitError, retryAtFrom } from "@/lib/errors";
import type { GitlabConfig } from "@/lib/settings";
import { nodeRequest } from "./http";
import type { ScmProvider } from "./provider";
import { branchMoved } from "./errors";
import { countChanges } from "@/lib/review/diff";
import type {
  CommitFileChange,
  DiffCommentInput,
  MergeRequestActivity,
  MergeRequestDetail,
  MergeRequestFile,
  MergeRequestFilter,
  MergeRequestRefs,
  MergeRequestSummary,
  MergeRequestThread,
  PullRequestInfo,
  ScmRepoInfo,
} from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */

const DEVELOPER = 30; // minimum access level that may push branches
const MAX_PAGES = 50;
const PATH_RE = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/;

type Query = Record<string, string | number | boolean | undefined>;

/** GitLab REST API v4 (gitlab.com and self-managed instances). Auth: personal/project access token with scope `api`. */
export class GitLabProvider implements ScmProvider {
  readonly kind = "gitlab" as const;
  private api: string;
  private userId: number | null = null;
  private identity: Promise<string> | null = null;

  constructor(private cfg: GitlabConfig) {
    this.api = `${cfg.baseUrl.replace(/\/+$/, "").replace(/\/api\/v4$/, "")}/api/v4`;
  }

  validatePath(fullName: string) {
    if (!PATH_RE.test(fullName)) throw new AppError(`Invalid GitLab project "${fullName}" – expected group/(subgroup/)project.`);
  }

  private pid(fullName: string) {
    this.validatePath(fullName);
    return encodeURIComponent(fullName);
  }

  private async raw(
    method: string,
    pathOrUrl: string,
    opts: { query?: Query; body?: unknown; what: string; allow404?: boolean; /** default application/json */ accept?: string },
  ): Promise<Response | null> {
    const url = new URL(pathOrUrl.startsWith("http") ? pathOrUrl : this.api + pathOrUrl);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    let res: Response;
    try {
      // node:http(s) instead of fetch – see ./http.ts (GitLab rejects fetch's Sec-Fetch-Mode header with 406).
      res = await nodeRequest(url, {
        method,
        headers: {
          "PRIVATE-TOKEN": this.cfg.token,
          Accept: opts.accept ?? "application/json",
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        timeoutMs: 120_000,
      });
    } catch (err) {
      throw new AppError(`GitLab is not reachable (${url.host}) while ${opts.what}: ${(err as Error).message}`, 502);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new AppError(`GitLab redirected the API request while ${opts.what} – check the base URL (and whether an SSO proxy blocks token access).`, 502);
    }
    if (res.status === 404 && opts.allow404) return null;
    if (!res.ok) {
      let detail = "";
      try {
        const b = await res.json();
        detail = typeof b.message === "string" ? b.message : b.message ? JSON.stringify(b.message) : (b.error_description ?? b.error ?? "");
      } catch {
        /* ignore */
      }
      if (res.status === 429) {
        const retryAt = retryAtFrom(res.headers);
        throw new RateLimitError(`GitLab rate limit reached while ${opts.what} – SpecHub pauses GitLab requests until ${retryAt.toLocaleTimeString()}.`, retryAt);
      }
      if (res.status === 401) throw new AppError(`GitLab authentication failed while ${opts.what} (401). ${detail}`.trim(), 401);
      if (res.status === 403) {
        // Fine-grained tokens name the missing permission themselves; classic tokens need scope "api".
        const hint = /fine-grained|permission/i.test(detail) ? "" : ' – a classic token needs scope "api", a fine-grained token the permissions listed in the README.';
        throw new AppError(`GitLab access denied while ${opts.what} (403). ${detail}${hint}`.trim(), 403);
      }
      if (res.status === 404) throw new AppError(`GitLab resource not found while ${opts.what} (404). Check the project path and token access.`, 404);
      const err = new AppError(`GitLab error while ${opts.what}: ${res.status} ${detail || res.statusText}`.trim(), res.status === 400 ? 400 : 502);
      (err as any).gitlabStatus = res.status;
      (err as any).gitlabMessage = detail;
      throw err;
    }
    return res;
  }

  private async json<T = any>(method: string, path: string, opts: { query?: Query; body?: unknown; what: string; allow404?: boolean }): Promise<T | null> {
    const res = await this.raw(method, path, opts);
    if (!res) return null;
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AppError(`GitLab returned no JSON while ${opts.what} – check the base URL.`, 502);
    }
  }

  /** Follows keyset (Link rel=next) or offset (x-next-page) pagination. */
  private async paginate<T = any>(path: string, query: Query, what: string, max = 1000): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = null;
    let q: Query = { per_page: 100, ...query };
    for (let page = 0; page < MAX_PAGES && out.length < max; page++) {
      const res = await this.raw("GET", next ?? path, { query: next ? undefined : q, what, allow404: true });
      if (!res) break;
      const batch = (await res.json()) as T[];
      out.push(...batch);
      const link = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
      const nextPage = res.headers.get("x-next-page");
      if (link) next = link;
      else if (nextPage) {
        next = null;
        q = { ...q, page: nextPage };
      } else break;
      if (!batch.length) break;
    }
    return out.slice(0, max);
  }

  async commitIdentity() {
    const me = await this.json("GET", "/user", { what: "reading the token owner" }).catch((err: AppError) => {
      if (err.status === 403) throw new AppError("The GitLab token may not read its user (/user) – set user.name and user.email in the clone's git config instead.", 403);
      throw err;
    });
    const email = me?.commit_email || me?.public_email || me?.email || `${me?.username}@noreply.${new URL(this.api).hostname}`;
    return { name: (me?.name as string) || (me?.username as string), email: email as string };
  }

  /**
   * Username of the token owner. Fine-grained tokens without the user permission "User: Read" get a 403 on /user –
   * the token is valid nevertheless (401 would mean invalid), so fall back to the token's own metadata.
   */
  whoami() {
    this.identity ??= (async () => {
      try {
        const me = await this.json("GET", "/user", { what: "authenticating" });
        this.userId = me.id;
        return me.username as string;
      } catch (err) {
        if ((err as AppError).status !== 403) throw err;
      }
      try {
        const t = await this.json("GET", "/personal_access_tokens/self", { what: "reading token details" });
        this.userId = t?.user_id ?? null;
        return `token “${t?.name ?? "?"}” (user #${t?.user_id ?? "?"})`;
      } catch (err) {
        if ((err as AppError).status !== 403) throw err;
      }
      return "fine-grained token (user details not permitted)";
    })();
    this.identity.catch(() => (this.identity = null));
    return this.identity;
  }

  /** Effective access level, or null when it cannot be determined with this token. */
  private async accessLevel(p: any): Promise<number | null> {
    // Effective membership incl. inherited group membership – `permissions` does not always reflect it.
    try {
      await this.whoami();
      if (this.userId !== null) {
        const m = await this.json("GET", `/projects/${p.id}/members/all/${this.userId}`, { what: "checking permissions", allow404: true });
        if (m?.access_level) return m.access_level;
      }
    } catch {
      /* fall back */
    }
    const direct = [p.permissions?.project_access?.access_level, p.permissions?.group_access?.access_level].filter((x) => typeof x === "number");
    return direct.length ? Math.max(...direct) : null;
  }

  private toInfo(p: any, canPush: boolean | null): ScmRepoInfo {
    return {
      fullName: p.path_with_namespace,
      defaultBranch: p.default_branch ?? "main",
      canPush,
      private: p.visibility !== "public",
      webUrl: p.web_url,
    };
  }

  async getRepo(fullName: string) {
    const p = await this.json("GET", `/projects/${this.pid(fullName)}`, { what: `reading project ${fullName}` });
    const level = await this.accessLevel(p);
    return this.toInfo(p, level === null ? null : level >= DEVELOPER);
  }

  async listRepositories() {
    const projects = await this.paginate(
      "/projects",
      { membership: true, min_access_level: DEVELOPER, simple: true, order_by: "last_activity_at", archived: false },
      "listing projects",
      500,
    );
    return projects.map((p) => this.toInfo(p, true));
  }

  async listBranches(fullName: string, prefix?: string) {
    const branches = await this.paginate(`/projects/${this.pid(fullName)}/repository/branches`, { search: prefix ? `^${prefix}` : undefined }, "listing branches");
    // GitLab's search is case-insensitive – keep exact prefix semantics.
    return branches.map((b) => b.name as string).filter((n) => !prefix || n.startsWith(prefix));
  }

  async searchBranches(fullName: string, text: string) {
    const branches = await this.paginate(`/projects/${this.pid(fullName)}/repository/branches`, { search: text }, "searching branches", 200);
    const needle = text.toLowerCase();
    return branches.map((b) => b.name as string).filter((n) => n.toLowerCase().includes(needle));
  }

  async branchHead(fullName: string, branch: string) {
    const b = await this.json("GET", `/projects/${this.pid(fullName)}/repository/branches/${encodeURIComponent(branch)}`, {
      what: `resolving branch ${branch}`,
      allow404: true,
    });
    return b?.commit?.id ?? null;
  }

  async mergeBase(fullName: string, a: string, b: string) {
    const q = `refs[]=${encodeURIComponent(a)}&refs[]=${encodeURIComponent(b)}`;
    const c = await this.json("GET", `/projects/${this.pid(fullName)}/repository/merge_base?${q}`, { what: "resolving the merge base", allow404: true }).catch(() => null);
    return c?.id ?? null;
  }

  async downloadTarball(fullName: string, sha: string) {
    const res = await this.raw("GET", `/projects/${this.pid(fullName)}/repository/archive.tar.gz`, {
      query: { sha },
      what: "downloading repository archive",
      accept: "application/gzip, application/x-gzip, application/octet-stream, */*",
    });
    return Buffer.from(await res!.arrayBuffer());
  }

  async listFiles(fullName: string, sha: string, dir: string) {
    const entries = await this.paginate(
      `/projects/${this.pid(fullName)}/repository/tree`,
      { ref: sha, path: dir.replace(/\/+$/, ""), recursive: true, pagination: "keyset" },
      "reading the repository tree",
      20_000,
    );
    return entries.filter((e) => e.type === "blob").map((e) => e.path as string);
  }

  async readFile(fullName: string, sha: string, filePath: string) {
    const res = await this.raw("GET", `/projects/${this.pid(fullName)}/repository/files/${encodeURIComponent(filePath)}/raw`, {
      query: { ref: sha },
      what: `reading ${filePath}`,
      allow404: true,
      accept: "text/plain, application/octet-stream, */*",
    });
    return res ? await res.text() : null;
  }

  private async fileExists(fullName: string, sha: string, filePath: string) {
    const res = await this.raw("HEAD", `/projects/${this.pid(fullName)}/repository/files/${encodeURIComponent(filePath)}`, {
      query: { ref: sha },
      what: `checking ${filePath}`,
      allow404: true,
    });
    return !!res;
  }

  async createBranchWithCommit(fullName: string, opts: { branch: string; baseSha: string; message: string; files: { path: string; content: string }[] }) {
    const pid = this.pid(fullName);
    // 1) Create the branch at the base commit. This is atomic and fails if the branch exists – never overwrite.
    try {
      await this.json("POST", `/projects/${pid}/repository/branches`, { query: { branch: opts.branch, ref: opts.baseSha }, what: "creating the feature branch" });
    } catch (err) {
      const e = err as any;
      if (e.gitlabStatus === 400 && /already exists/i.test(e.gitlabMessage ?? "")) {
        throw new AppError(`Branch "${opts.branch}" already exists in ${fullName}. It will not be overwritten.`, 409, "BRANCH_EXISTS");
      }
      throw err;
    }
    // 2) One commit with all files (create or update depending on the base state).
    try {
      const actions = [];
      for (const f of opts.files) {
        actions.push({ action: (await this.fileExists(fullName, opts.baseSha, f.path)) ? "update" : "create", file_path: f.path, content: f.content });
      }
      const commit = await this.json("POST", `/projects/${pid}/repository/commits`, {
        body: { branch: opts.branch, commit_message: opts.message, actions },
        what: "committing the OpenSpec files",
      });
      return { commitSha: commit.id as string };
    } catch (err) {
      // Do not leave an empty branch behind.
      await this.raw("DELETE", `/projects/${pid}/repository/branches/${encodeURIComponent(opts.branch)}`, { what: "cleaning up", allow404: true }).catch(() => null);
      throw err;
    }
  }

  async commitToBranch(fullName: string, opts: { branch: string; expectedHeadSha: string; message: string; changes: CommitFileChange[] }) {
    const pid = this.pid(fullName);
    if ((await this.branchHead(fullName, opts.branch)) !== opts.expectedHeadSha) throw branchMoved(fullName, opts.branch);
    const actions = opts.changes.map((c) =>
      c.action === "delete"
        ? { action: "delete", file_path: c.path }
        : {
            action: c.action,
            file_path: c.path,
            content: (c.content ?? Buffer.alloc(0)).toString("base64"),
            encoding: "base64",
            ...(c.executable ? { execute_filemode: true } : {}),
          },
    );
    const commit = await this.json("POST", `/projects/${pid}/repository/commits`, {
      body: { branch: opts.branch, commit_message: opts.message, actions },
      what: `pushing to ${opts.branch}`,
    });
    return { commitSha: commit.id as string };
  }

  private toMr(m: any): PullRequestInfo {
    const state = m.state === "merged" ? "merged" : m.state === "opened" ? "open" : "closed";
    return { url: m.web_url, number: m.iid, draft: !!(m.draft ?? m.work_in_progress), state };
  }

  async findPullRequest(fullName: string, branch: string, opts?: { anyState?: boolean }) {
    const list = await this.json<any[]>("GET", `/projects/${this.pid(fullName)}/merge_requests`, {
      query: { source_branch: branch, state: opts?.anyState ? "all" : "opened", order_by: "updated_at", per_page: 20 },
      what: "looking up merge requests",
    });
    const mrs = (list ?? []).map((m) => this.toMr(m));
    return mrs.find((m) => m.state === "open") ?? (opts?.anyState ? mrs.find((m) => m.state === "merged") : undefined) ?? null;
  }

  async createPullRequest(fullName: string, opts: { branch: string; baseBranch: string; title: string; body: string; draft: boolean }) {
    const mr = await this.json("POST", `/projects/${this.pid(fullName)}/merge_requests`, {
      body: {
        source_branch: opts.branch,
        target_branch: opts.baseBranch,
        title: opts.draft && !/^draft:/i.test(opts.title) ? `Draft: ${opts.title}` : opts.title,
        description: opts.body,
        remove_source_branch: true,
      },
      what: "creating the merge request",
    });
    return this.toMr(mr);
  }

  treeUrl(webUrl: string, ref: string, path?: string) {
    return `${webUrl}/-/tree/${encodeURI(ref)}${path ? `/${path}` : ""}`;
  }

  /* ---------------------------------------------------------------- */
  /* Code review                                                      */
  /* ---------------------------------------------------------------- */

  private toMrSummary(m: any): MergeRequestSummary {
    // references.full = "group/sub/project!12"; web_url = https://host/group/sub/project/-/merge_requests/12
    const fromRef = typeof m.references?.full === "string" ? m.references.full.replace(/!\d+$/, "") : "";
    const fromUrl = String(m.web_url ?? "").replace(/^[a-z]+:\/\/[^/]+\//i, "").replace(/\/-\/merge_requests\/\d+.*$/, "");
    return {
      provider: "gitlab",
      repository: fromRef || fromUrl,
      number: m.iid,
      title: m.title,
      url: m.web_url,
      author: m.author?.username ?? "",
      draft: !!(m.draft ?? m.work_in_progress),
      sourceBranch: m.source_branch ?? null,
      targetBranch: m.target_branch ?? null,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    };
  }

  async listMergeRequests(filter: MergeRequestFilter): Promise<MergeRequestSummary[]> {
    let query: Query;
    if (filter === "authored") {
      query = { scope: "created_by_me", state: "opened", order_by: "updated_at" };
    } else {
      await this.whoami();
      if (this.userId === null) {
        throw new AppError('Listing merge requests waiting for your review needs your GitLab user id – grant the fine-grained token the user permission "User: Read" (section "User", not "Group and project").', 403);
      }
      query = { scope: "all", state: "opened", reviewer_id: this.userId, order_by: "updated_at" };
    }
    const list = await this.paginate("/merge_requests", query, "listing merge requests", 200);
    return list.map((m) => this.toMrSummary(m));
  }

  private async mrJson(fullName: string, number: number) {
    return this.json("GET", `/projects/${this.pid(fullName)}/merge_requests/${number}`, { what: `reading merge request !${number}` });
  }

  async getMergeRequest(fullName: string, number: number): Promise<MergeRequestDetail> {
    const m = await this.mrJson(fullName, number);
    const refs = m.diff_refs ?? {};
    if (!refs.head_sha || !refs.base_sha) {
      throw new AppError(`GitLab has not computed the diff of merge request !${number} yet – try again in a moment.`, 409);
    }
    return {
      ...this.toMrSummary(m),
      repository: fullName,
      sourceBranch: m.source_branch,
      targetBranch: m.target_branch,
      description: m.description ?? "",
      state: m.state,
      headSha: refs.head_sha,
      baseSha: refs.base_sha,
      startSha: refs.start_sha ?? null,
      reviewers: (m.reviewers ?? []).map((r: any) => r.username),
    };
  }

  async getMergeRequestFiles(fullName: string, number: number): Promise<MergeRequestFile[]> {
    const pid = this.pid(fullName);
    // /diffs (GitLab ≥ 15.7, paginated); older instances only have /changes.
    let diffs: any[] = await this.paginate(`/projects/${pid}/merge_requests/${number}/diffs`, {}, "reading the merge request diff", 3000);
    if (!diffs.length) {
      const changes = await this.json("GET", `/projects/${pid}/merge_requests/${number}/changes`, { what: "reading the merge request changes", allow404: true });
      diffs = changes?.changes ?? [];
    }
    return diffs.map((d) => {
      const patch = typeof d.diff === "string" && d.diff && !d.too_large ? d.diff : null;
      return {
        path: d.new_path,
        oldPath: d.old_path ?? d.new_path,
        status: d.new_file ? "added" : d.deleted_file ? "deleted" : d.renamed_file ? "renamed" : "modified",
        ...countChanges(patch),
        patch,
      };
    });
  }

  async createDiffComment(fullName: string, number: number, refs: MergeRequestRefs, c: DiffCommentInput) {
    // Added lines: new_line only · removed lines: old_line only · unchanged (context) lines: both.
    const position: Record<string, unknown> = {
      position_type: "text",
      base_sha: refs.baseSha,
      start_sha: refs.startSha ?? refs.baseSha,
      head_sha: refs.headSha,
      old_path: c.oldPath,
      new_path: c.path,
      ...(c.newLine !== null ? { new_line: c.newLine } : {}),
      ...(c.oldLine !== null ? { old_line: c.oldLine } : {}),
    };
    try {
      const d = await this.json("POST", `/projects/${this.pid(fullName)}/merge_requests/${number}/discussions`, {
        body: { body: c.body, position },
        what: "creating a diff comment",
      });
      const noteId = d?.notes?.[0]?.id;
      return { url: noteId ? `${refs.url}#note_${noteId}` : null };
    } catch (err) {
      const e = err as any;
      if (e.gitlabStatus === 400) throw new AppError(`GitLab rejected the diff comment on ${c.path}:${c.newLine ?? c.oldLine} (not part of the diff?): ${e.gitlabMessage ?? ""}`, 422);
      throw err;
    }
  }

  async listMergeRequestThreads(fullName: string, number: number, mrUrl: string): Promise<MergeRequestThread[]> {
    const list = await this.paginate(`/projects/${this.pid(fullName)}/merge_requests/${number}/discussions`, {}, "reading the merge request discussions");
    const out: MergeRequestThread[] = [];
    for (const d of list) {
      const notes = (d.notes ?? []).filter((n: any) => !n.system);
      if (!notes.length) continue;
      const pos = notes[0].position;
      out.push({
        id: String(d.id),
        path: pos?.new_path ?? pos?.old_path ?? null,
        line: pos?.new_line ?? pos?.old_line ?? null,
        side: pos ? (pos.new_line != null ? "new" : pos.old_line != null ? "old" : null) : null,
        positionHeadSha: pos?.head_sha ?? null,
        resolved: notes[0].resolvable ? !!notes[0].resolved : null,
        notes: notes.map((n: any) => ({ id: String(n.id), author: n.author?.username ?? "", body: n.body ?? "", createdAt: n.created_at ?? "", url: `${mrUrl}#note_${n.id}` })),
      });
    }
    return out;
  }

  async resolveMergeRequestThread(fullName: string, number: number, threadId: string, resolved: boolean) {
    try {
      await this.json("PUT", `/projects/${this.pid(fullName)}/merge_requests/${number}/discussions/${encodeURIComponent(threadId)}`, {
        query: { resolved: String(resolved) },
        what: `${resolved ? "resolving" : "reopening"} a thread of merge request !${number}`,
      });
    } catch (err) {
      const status = (err as { gitlabStatus?: number }).gitlabStatus;
      if (status === 400 || status === 403 || status === 405) {
        throw new AppError(`GitLab cannot ${resolved ? "resolve" : "reopen"} this thread: ${(err as { gitlabMessage?: string }).gitlabMessage || (err as Error).message}`, 422);
      }
      throw err;
    }
  }

  async getMergeRequestActivity(fullName: string, number: number): Promise<MergeRequestActivity> {
    const pid = this.pid(fullName);
    // Approvals carry no time – GitLab resets them on push when the project is configured to.
    const approvals = await this.json("GET", `/projects/${pid}/merge_requests/${number}/approvals`, { what: `reading the approvals of merge request !${number}`, allow404: true }).catch(() => null);
    // Diff versions, newest first. GitLab also adds one when the target branch moves (same head) – only a new head is a push.
    const versions = await this.json<any[]>("GET", `/projects/${pid}/merge_requests/${number}/versions`, { query: { per_page: 100 }, what: `reading the versions of merge request !${number}`, allow404: true }).catch(() => null);
    const list = versions ?? [];
    const pushed = list.find((v, i) => i === list.length - 1 || v.head_commit_sha !== list[i + 1].head_commit_sha);
    return {
      reviews: ((approvals?.approved_by ?? []) as any[])
        .map((a) => ({ user: String(a.user?.username ?? ""), state: "approved" as const, at: null }))
        .filter((r) => r.user),
      lastPushAt: pushed?.created_at ?? null,
    };
  }

  async approveMergeRequest(fullName: string, number: number, headSha: string) {
    await this.json("POST", `/projects/${this.pid(fullName)}/merge_requests/${number}/approve`, { body: { sha: headSha }, what: `approving merge request !${number}` });
  }

  async mergeMergeRequest(fullName: string, number: number, headSha: string) {
    try {
      const m = await this.json("PUT", `/projects/${this.pid(fullName)}/merge_requests/${number}/merge`, { body: { sha: headSha }, what: `merging merge request !${number}` });
      return { url: m?.web_url ?? null };
    } catch (err) {
      const status = (err as { gitlabStatus?: number }).gitlabStatus;
      if (status === 405 || status === 406 || status === 409) throw new AppError(`GitLab cannot merge merge request !${number}: ${(err as { gitlabMessage?: string }).gitlabMessage || (err as Error).message}`, 409);
      throw err;
    }
  }

  async createMergeRequestNote(fullName: string, number: number, refs: MergeRequestRefs, body: string) {
    const n = await this.json("POST", `/projects/${this.pid(fullName)}/merge_requests/${number}/notes`, { body: { body }, what: "commenting on the merge request" });
    return { url: n?.id ? `${refs.url}#note_${n.id}` : null };
  }
}
