import "server-only";
import { Octokit } from "@octokit/rest";
import { AppError, RateLimitError, retryAtFrom } from "@/lib/errors";
import type { GithubConfig } from "@/lib/settings";
import type { ScmProvider } from "./provider";
import { branchMoved } from "./errors";
import type {
  CommitFileChange,
  DiffCommentInput,
  MergeRequestActivity,
  MergeRequestDetail,
  MergeRequestReviewEvent,
  MergeRequestFile,
  MergeRequestFilter,
  MergeRequestRefs,
  MergeRequestSummary,
  MergeRequestThread,
  PullRequestInfo,
  ScmRepoInfo,
} from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */

function split(fullName: string) {
  const [owner, repo, ...rest] = fullName.split("/");
  if (!owner || !repo || rest.length) throw new AppError(`Invalid GitHub repository "${fullName}" – expected owner/repo.`);
  return { owner, repo };
}

function wrap(err: unknown, what: string): never {
  if (err instanceof AppError) throw err;
  const e = err as { status?: number; message?: string; response?: { headers?: Record<string, string | undefined> } };
  const h = e?.response?.headers ?? {};
  if ((e?.status === 403 || e?.status === 429) && (/rate limit/i.test(e.message ?? "") || h["x-ratelimit-remaining"] === "0")) {
    const retryAt = retryAtFrom({ get: (n) => h[n] });
    const secondary = /secondary/i.test(e.message ?? "");
    throw new RateLimitError(
      `GitHub ${secondary ? "secondary " : ""}rate limit reached while ${what} – SpecHub pauses GitHub requests until ${retryAt.toLocaleTimeString()}.`,
      retryAt,
    );
  }
  if (e?.status === 401) throw new AppError(`GitHub authentication failed while ${what} (401).`, 401);
  if (e?.status === 403) throw new AppError(`GitHub access denied while ${what} (403): ${e.message ?? ""}`, 403);
  if (e?.status === 404) throw new AppError(`GitHub resource not found while ${what} (404). Check repository name and token access.`, 404);
  throw new AppError(`GitHub error while ${what}: ${e?.message ?? String(err)}`, 502);
}

export class GitHubProvider implements ScmProvider {
  readonly kind = "github" as const;
  private octokit: Octokit;

  private apiUrl: string;

  constructor(cfg: GithubConfig) {
    this.apiUrl = cfg.apiUrl;
    this.octokit = new Octokit({ auth: cfg.token, baseUrl: cfg.apiUrl, userAgent: "spechub-poc" });
  }

  validatePath(fullName: string) {
    split(fullName);
  }

  async whoami() {
    try {
      return (await this.octokit.rest.users.getAuthenticated()).data.login;
    } catch (err) {
      wrap(err, "authenticating");
    }
  }

  async commitIdentity() {
    try {
      const me = (await this.octokit.rest.users.getAuthenticated()).data;
      // No public e-mail: GitHub's noreply address, which still attributes the commit to the account.
      const host = /\/\/api\.github\.com/.test(this.apiUrl) ? "github.com" : new URL(this.apiUrl).hostname;
      const email = me.email || (host === "github.com" ? `${me.id}+${me.login}@users.noreply.github.com` : `${me.login}@users.noreply.${host}`);
      return { name: me.name || me.login, email };
    } catch (err) {
      wrap(err, "reading the token owner");
    }
  }

  private toInfo(r: any): ScmRepoInfo {
    return { fullName: r.full_name, defaultBranch: r.default_branch, canPush: !!r.permissions?.push, private: !!r.private, webUrl: r.html_url };
  }

  async getRepo(fullName: string) {
    try {
      return this.toInfo((await this.octokit.rest.repos.get(split(fullName))).data);
    } catch (err) {
      wrap(err, `reading repository ${fullName}`);
    }
  }

  async listRepositories() {
    try {
      const repos = await this.octokit.paginate(this.octokit.rest.repos.listForAuthenticatedUser, { per_page: 100, sort: "updated" });
      return repos.slice(0, 500).map((r) => this.toInfo(r));
    } catch (err) {
      wrap(err, "listing repositories");
    }
  }

  async listBranches(fullName: string, prefix?: string) {
    const { owner, repo } = split(fullName);
    try {
      if (prefix) {
        const refs = await this.octokit.rest.git.listMatchingRefs({ owner, repo, ref: `heads/${prefix}` });
        return refs.data.map((r) => r.ref.replace(/^refs\/heads\//, ""));
      }
      const branches = await this.octokit.paginate(this.octokit.rest.repos.listBranches, { owner, repo, per_page: 100 });
      return branches.slice(0, 1000).map((b) => b.name);
    } catch (err) {
      wrap(err, "listing branches");
    }
  }

  async mergeBase(fullName: string, a: string, b: string) {
    const { owner, repo } = split(fullName);
    try {
      const cmp = await this.octokit.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `${a}...${b}`, per_page: 1 });
      return cmp.data.merge_base_commit?.sha ?? null;
    } catch {
      return null;
    }
  }

  async searchBranches(fullName: string, text: string) {
    // GitHub has no branch search – list them (capped like listBranches) and filter.
    const needle = text.toLowerCase();
    return (await this.listBranches(fullName)).filter((n) => n.toLowerCase().includes(needle));
  }

  async branchHead(fullName: string, branch: string) {
    const { owner, repo } = split(fullName);
    try {
      return (await this.octokit.rest.git.getRef({ owner, repo, ref: `heads/${branch}` })).data.object.sha;
    } catch (err) {
      if ((err as any)?.status === 404) return null;
      wrap(err, `resolving branch ${branch}`);
    }
  }

  async downloadTarball(fullName: string, sha: string) {
    try {
      const res = await this.octokit.rest.repos.downloadTarballArchive({ ...split(fullName), ref: sha });
      return Buffer.from(res.data as ArrayBuffer);
    } catch (err) {
      wrap(err, "downloading repository archive");
    }
  }

  async listFiles(fullName: string, sha: string, dir: string) {
    const { owner, repo } = split(fullName);
    try {
      const tree = (await this.octokit.rest.git.getTree({ owner, repo, tree_sha: sha, recursive: "true" })).data.tree;
      const prefix = dir.replace(/\/+$/, "") + "/";
      return tree.filter((e) => e.type === "blob" && e.path?.startsWith(prefix)).map((e) => e.path!);
    } catch (err) {
      if ((err as any)?.status === 404) return [];
      wrap(err, "reading the repository tree");
    }
  }

  async readFile(fullName: string, sha: string, filePath: string) {
    try {
      const res = await this.octokit.rest.repos.getContent({ ...split(fullName), path: filePath, ref: sha });
      const d = res.data as any;
      if (Array.isArray(d) || d.type !== "file") return null;
      if (typeof d.content === "string" && d.encoding === "base64") return Buffer.from(d.content, "base64").toString("utf8");
      // Large files: fall back to the blob API
      const blob = await this.octokit.rest.git.getBlob({ ...split(fullName), file_sha: d.sha });
      return Buffer.from(blob.data.content, "base64").toString("utf8");
    } catch (err) {
      if ((err as any)?.status === 404) return null;
      wrap(err, `reading ${filePath}`);
    }
  }

  async createBranchWithCommit(fullName: string, opts: { branch: string; baseSha: string; message: string; files: { path: string; content: string }[] }) {
    const { owner, repo } = split(fullName);
    try {
      const baseCommit = await this.octokit.rest.git.getCommit({ owner, repo, commit_sha: opts.baseSha });
      const tree = await this.octokit.rest.git.createTree({
        owner,
        repo,
        base_tree: baseCommit.data.tree.sha,
        tree: opts.files.map((f) => ({ path: f.path, mode: "100644" as const, type: "blob" as const, content: f.content })),
      });
      const commit = await this.octokit.rest.git.createCommit({ owner, repo, message: opts.message, tree: tree.data.sha, parents: [opts.baseSha] });
      try {
        // Creating the ref is atomic – it fails if the branch appeared in the meantime.
        await this.octokit.rest.git.createRef({ owner, repo, ref: `refs/heads/${opts.branch}`, sha: commit.data.sha });
      } catch (err) {
        if ((err as any)?.status === 422) {
          throw new AppError(`Branch "${opts.branch}" already exists in ${fullName}. It will not be overwritten.`, 409, "BRANCH_EXISTS");
        }
        throw err;
      }
      return { commitSha: commit.data.sha };
    } catch (err) {
      wrap(err, "creating the feature branch");
    }
  }

  async commitToBranch(fullName: string, opts: { branch: string; expectedHeadSha: string; message: string; changes: CommitFileChange[] }) {
    const { owner, repo } = split(fullName);
    try {
      const head = await this.branchHead(fullName, opts.branch);
      if (head !== opts.expectedHeadSha) throw branchMoved(fullName, opts.branch);
      const baseCommit = await this.octokit.rest.git.getCommit({ owner, repo, commit_sha: opts.expectedHeadSha });
      const tree: { path: string; mode: "100644" | "100755"; type: "blob"; sha: string | null }[] = [];
      for (const c of opts.changes) {
        if (c.action === "delete") {
          tree.push({ path: c.path, mode: "100644", type: "blob", sha: null });
          continue;
        }
        const blob = await this.octokit.rest.git.createBlob({ owner, repo, content: (c.content ?? Buffer.alloc(0)).toString("base64"), encoding: "base64" });
        tree.push({ path: c.path, mode: c.executable ? "100755" : "100644", type: "blob", sha: blob.data.sha });
      }
      const newTree = await this.octokit.rest.git.createTree({ owner, repo, base_tree: baseCommit.data.tree.sha, tree: tree as never });
      const commit = await this.octokit.rest.git.createCommit({ owner, repo, message: opts.message, tree: newTree.data.sha, parents: [opts.expectedHeadSha] });
      try {
        // force=false: fails unless the new commit is a fast-forward of the current head.
        await this.octokit.rest.git.updateRef({ owner, repo, ref: `heads/${opts.branch}`, sha: commit.data.sha, force: false });
      } catch (err) {
        if ((err as any)?.status === 422) throw branchMoved(fullName, opts.branch);
        throw err;
      }
      return { commitSha: commit.data.sha };
    } catch (err) {
      wrap(err, `pushing to ${opts.branch}`);
    }
  }

  private toPr(p: any): PullRequestInfo {
    const state = p.merged_at ? "merged" : p.state === "open" ? "open" : "closed";
    return { url: p.html_url, number: p.number, draft: !!p.draft, state };
  }

  async findPullRequest(fullName: string, branch: string, opts?: { anyState?: boolean }) {
    const { owner, repo } = split(fullName);
    try {
      const prs = await this.octokit.rest.pulls.list({ owner, repo, head: `${owner}:${branch}`, state: opts?.anyState ? "all" : "open", sort: "updated", direction: "desc", per_page: 20 });
      const list = prs.data.map((p) => this.toPr(p));
      return list.find((p) => p.state === "open") ?? (opts?.anyState ? list.find((p) => p.state === "merged") : undefined) ?? null;
    } catch (err) {
      wrap(err, "looking up pull requests");
    }
  }

  async createPullRequest(fullName: string, opts: { branch: string; baseBranch: string; title: string; body: string; draft: boolean }) {
    const { owner, repo } = split(fullName);
    try {
      const pr = await this.octokit.rest.pulls.create({ owner, repo, head: opts.branch, base: opts.baseBranch, title: opts.title, body: opts.body, draft: opts.draft });
      return this.toPr(pr.data);
    } catch (err) {
      wrap(err, "creating the pull request");
    }
  }

  treeUrl(webUrl: string, ref: string, path?: string) {
    return `${webUrl}/tree/${encodeURI(ref)}${path ? `/${path}` : ""}`;
  }

  /* ---------------------------------------------------------------- */
  /* Code review                                                      */
  /* ---------------------------------------------------------------- */

  async listMergeRequests(filter: MergeRequestFilter): Promise<MergeRequestSummary[]> {
    const who = filter === "authored" ? "author:@me" : "review-requested:@me";
    try {
      const res = await this.octokit.rest.search.issuesAndPullRequests({ q: `is:pr is:open archived:false ${who}`, sort: "updated", order: "desc", per_page: 100 });
      return res.data.items.map((i: any) => ({
        provider: "github" as const,
        repository: String(i.repository_url ?? "").split("/").slice(-2).join("/"),
        number: i.number,
        title: i.title,
        url: i.html_url,
        author: i.user?.login ?? "",
        draft: !!i.draft,
        sourceBranch: null,
        targetBranch: null,
        createdAt: i.created_at,
        updatedAt: i.updated_at,
      }));
    } catch (err) {
      wrap(err, "listing pull requests");
    }
  }

  async getMergeRequest(fullName: string, number: number): Promise<MergeRequestDetail> {
    const { owner, repo } = split(fullName);
    try {
      const p = (await this.octokit.rest.pulls.get({ owner, repo, pull_number: number })).data;
      // base.sha is the target branch head – the diff GitHub shows is against the merge base.
      let baseSha = p.base.sha;
      try {
        const cmp = await this.octokit.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `${p.base.sha}...${p.head.sha}`, per_page: 1 });
        baseSha = cmp.data.merge_base_commit?.sha ?? baseSha;
      } catch {
        /* fall back to the target head */
      }
      return {
        provider: "github",
        repository: fullName,
        number: p.number,
        title: p.title,
        url: p.html_url,
        author: p.user?.login ?? "",
        draft: !!p.draft,
        sourceBranch: p.head.ref,
        targetBranch: p.base.ref,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        description: p.body ?? "",
        state: p.merged_at ? "merged" : p.state,
        headSha: p.head.sha,
        baseSha,
        startSha: null,
        reviewers: (p.requested_reviewers ?? []).map((r: any) => r.login),
      };
    } catch (err) {
      wrap(err, `reading pull request #${number}`);
    }
  }

  async getMergeRequestFiles(fullName: string, number: number): Promise<MergeRequestFile[]> {
    const { owner, repo } = split(fullName);
    try {
      const files = await this.octokit.paginate(this.octokit.rest.pulls.listFiles, { owner, repo, pull_number: number, per_page: 100 });
      return files.map((f) => ({
        path: f.filename,
        oldPath: f.previous_filename ?? f.filename,
        status: f.status === "added" ? "added" : f.status === "removed" ? "deleted" : f.status === "renamed" ? "renamed" : "modified",
        additions: f.additions,
        deletions: f.deletions,
        patch: f.patch ?? null,
      }));
    } catch (err) {
      wrap(err, `reading the changes of pull request #${number}`);
    }
  }

  async createDiffComment(fullName: string, number: number, refs: MergeRequestRefs, c: DiffCommentInput) {
    const { owner, repo } = split(fullName);
    const side = c.newLine !== null ? "RIGHT" : "LEFT";
    const line = c.newLine ?? c.oldLine!;
    try {
      const res = await this.octokit.rest.pulls.createReviewComment({
        owner,
        repo,
        pull_number: number,
        commit_id: refs.headSha,
        path: side === "RIGHT" ? c.path : c.oldPath,
        body: c.body,
        line,
        side,
        ...(c.startLine && c.startLine < line ? { start_line: c.startLine, start_side: side } : {}),
      });
      return { url: res.data.html_url ?? null };
    } catch (err) {
      if ((err as any)?.status === 422) throw new AppError(`GitHub rejected the inline comment on ${c.path}:${line} (not part of the diff?): ${(err as any)?.message ?? ""}`, 422);
      wrap(err, "creating a review comment");
    }
  }

  async listMergeRequestThreads(fullName: string, number: number): Promise<MergeRequestThread[]> {
    const { owner, repo } = split(fullName);
    const note = (c: any) => ({ id: String(c.id), author: c.user?.login ?? "", body: c.body ?? "", createdAt: c.created_at ?? "", url: c.html_url ?? null });
    try {
      // Sequential – parallel requests are what trips GitHub's secondary rate limit.
      const inline: any[] = await this.octokit.paginate(this.octokit.rest.pulls.listReviewComments, { owner, repo, pull_number: number, per_page: 100 });
      const general: any[] = await this.octokit.paginate(this.octokit.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 });
      const threads = new Map<number, MergeRequestThread>();
      for (const c of [...inline].sort((a, b) => a.id - b.id)) {
        const root = c.in_reply_to_id ?? c.id;
        let t = threads.get(root);
        if (!t)
          threads.set(
            root,
            (t = {
              id: `review-${root}`,
              path: c.path ?? null,
              line: c.line ?? c.original_line ?? null,
              side: c.side === "LEFT" ? "old" : "new",
              // GitHub drops `line` when the commented line is no longer part of the current diff.
              outdated: c.line == null,
              resolved: null,
              notes: [],
            }),
          );
        t.notes.push(note(c));
      }
      // Resolution state only exists in GraphQL; without it (token scope, GHES quirks) threads stay "unknown".
      const states = await this.reviewThreadStates(owner, repo, number).catch(() => null);
      for (const [root, t] of threads) {
        const s = states?.get(root);
        if (s) t.resolved = s.resolved;
      }
      return [...threads.values(), ...general.map((c) => ({ id: `issue-${c.id}`, path: null, line: null, resolved: null, notes: [note(c)] }))];
    } catch (err) {
      wrap(err, "reading the pull request comments");
    }
  }

  /** Review threads of a pull request by the database id of their first comment: GraphQL node id + resolved. */
  private async reviewThreadStates(owner: string, repo: string, number: number): Promise<Map<number, { nodeId: string; resolved: boolean }>> {
    const out = new Map<number, { nodeId: string; resolved: boolean }>();
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const res: any = await this.octokit.graphql(
        `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
          repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
            reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id isResolved comments(first: 1) { nodes { databaseId } } } }
          } }
        }`,
        { owner, repo, number, after },
      );
      const threads = res?.repository?.pullRequest?.reviewThreads;
      for (const t of threads?.nodes ?? []) {
        const root = t?.comments?.nodes?.[0]?.databaseId;
        if (root) out.set(root, { nodeId: t.id, resolved: !!t.isResolved });
      }
      if (!threads?.pageInfo?.hasNextPage) break;
      after = threads.pageInfo.endCursor;
    }
    return out;
  }

  async resolveMergeRequestThread(fullName: string, number: number, threadId: string, resolved: boolean) {
    const root = Number(threadId.match(/^review-(\d+)$/)?.[1]);
    if (!root) throw new AppError("Only review comment threads can be resolved on GitHub – general comments cannot.", 422);
    const { owner, repo } = split(fullName);
    try {
      const thread = (await this.reviewThreadStates(owner, repo, number)).get(root);
      if (!thread) throw new AppError(`The thread was not found on pull request #${number}.`, 404);
      await this.octokit.graphql(
        resolved
          ? `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`
          : `mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`,
        { id: thread.nodeId },
      );
    } catch (err) {
      wrap(err, `${resolved ? "resolving" : "reopening"} a review thread`);
    }
  }

  async getMergeRequestActivity(fullName: string, number: number, headSha: string): Promise<MergeRequestActivity> {
    const { owner, repo } = split(fullName);
    const STATE: Record<string, MergeRequestReviewEvent["state"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", COMMENTED: "commented", DISMISSED: "dismissed" };
    try {
      // Sequential – parallel requests are what trips GitHub's secondary rate limit.
      const list: any[] = await this.octokit.paginate(this.octokit.rest.pulls.listReviews, { owner, repo, pull_number: number, per_page: 100 });
      let lastPushAt: string | null = null;
      try {
        lastPushAt = (await this.octokit.rest.git.getCommit({ owner, repo, commit_sha: headSha })).data.committer?.date ?? null;
      } catch {
        /* unknown */
      }
      const reviews = list
        .filter((r) => r.user?.login && STATE[r.state])
        .map((r) => ({ user: String(r.user.login), state: STATE[r.state], at: r.submitted_at ?? null }));
      return { reviews, lastPushAt };
    } catch (err) {
      wrap(err, `reading the reviews of pull request #${number}`);
    }
  }

  async approveMergeRequest(fullName: string, number: number, headSha: string) {
    const { owner, repo } = split(fullName);
    try {
      await this.octokit.rest.pulls.createReview({ owner, repo, pull_number: number, event: "APPROVE", commit_id: headSha });
    } catch (err) {
      const e = err as { status?: number; message?: string };
      if (e?.status === 422) throw new AppError(`GitHub did not accept the approval: ${e.message ?? "unprocessable"} (you cannot approve your own pull request).`, 422);
      wrap(err, `approving pull request #${number}`);
    }
  }

  async mergeMergeRequest(fullName: string, number: number, headSha: string) {
    const { owner, repo } = split(fullName);
    try {
      // The repository decides which merge methods are allowed – prefer a merge commit, then squash, then rebase.
      const info = (await this.octokit.rest.repos.get({ owner, repo })).data;
      const method = info.allow_merge_commit !== false ? "merge" : info.allow_squash_merge ? "squash" : "rebase";
      const res = await this.octokit.rest.pulls.merge({ owner, repo, pull_number: number, sha: headSha, merge_method: method });
      if (!res.data.merged) throw new AppError(`GitHub did not merge pull request #${number}: ${res.data.message}`, 409);
      return { url: null };
    } catch (err) {
      const e = err as { status?: number; message?: string };
      if (e?.status === 405 || e?.status === 409) throw new AppError(`GitHub cannot merge pull request #${number}: ${e.message ?? "not mergeable"}`, 409);
      wrap(err, `merging pull request #${number}`);
    }
  }

  async createMergeRequestNote(fullName: string, number: number, _refs: MergeRequestRefs, body: string) {
    const { owner, repo } = split(fullName);
    try {
      const res = await this.octokit.rest.issues.createComment({ owner, repo, issue_number: number, body });
      return { url: res.data.html_url ?? null };
    } catch (err) {
      wrap(err, "commenting on the pull request");
    }
  }
}
