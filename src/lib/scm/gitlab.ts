import "server-only";
import { AppError } from "@/lib/errors";
import type { GitlabConfig } from "@/lib/settings";
import { nodeRequest } from "./http";
import type { ScmProvider } from "./provider";
import { branchMoved } from "./errors";
import type { CommitFileChange, PullRequestInfo, ScmRepoInfo } from "./types";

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

  async branchHead(fullName: string, branch: string) {
    const b = await this.json("GET", `/projects/${this.pid(fullName)}/repository/branches/${encodeURIComponent(branch)}`, {
      what: `resolving branch ${branch}`,
      allow404: true,
    });
    return b?.commit?.id ?? null;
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
    return { url: m.web_url, number: m.iid, draft: !!(m.draft ?? m.work_in_progress) };
  }

  async findPullRequest(fullName: string, branch: string) {
    const list = await this.json<any[]>("GET", `/projects/${this.pid(fullName)}/merge_requests`, {
      query: { source_branch: branch, state: "opened", per_page: 5 },
      what: "looking up merge requests",
    });
    return list?.[0] ? this.toMr(list[0]) : null;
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
}
