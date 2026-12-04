import "server-only";
import { Octokit } from "@octokit/rest";
import { AppError } from "@/lib/errors";
import type { GithubConfig } from "@/lib/settings";
import type { ScmProvider } from "./provider";
import { branchMoved } from "./errors";
import type { CommitFileChange, PullRequestInfo, ScmRepoInfo } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */

function split(fullName: string) {
  const [owner, repo, ...rest] = fullName.split("/");
  if (!owner || !repo || rest.length) throw new AppError(`Invalid GitHub repository "${fullName}" – expected owner/repo.`);
  return { owner, repo };
}

function wrap(err: unknown, what: string): never {
  if (err instanceof AppError) throw err;
  const e = err as { status?: number; message?: string };
  if (e?.status === 401) throw new AppError(`GitHub authentication failed while ${what} (401).`, 401);
  if (e?.status === 403) throw new AppError(`GitHub access denied while ${what} (403): ${e.message ?? ""}`, 403);
  if (e?.status === 404) throw new AppError(`GitHub resource not found while ${what} (404). Check repository name and token access.`, 404);
  throw new AppError(`GitHub error while ${what}: ${e?.message ?? String(err)}`, 502);
}

export class GitHubProvider implements ScmProvider {
  readonly kind = "github" as const;
  private octokit: Octokit;

  constructor(cfg: GithubConfig) {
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
    return { url: p.html_url, number: p.number, draft: !!p.draft };
  }

  async findPullRequest(fullName: string, branch: string) {
    const { owner, repo } = split(fullName);
    try {
      const prs = await this.octokit.rest.pulls.list({ owner, repo, head: `${owner}:${branch}`, state: "open", per_page: 5 });
      return prs.data[0] ? this.toPr(prs.data[0]) : null;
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
}
