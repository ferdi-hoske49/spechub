"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { toast } from "sonner";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FolderKanban,
  GitBranch,
  Hammer,
  Loader2,
  Plug,
  Plus,
  Save,
  SquareKanban,
  Trash2,
  UserRound,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useWorkspace } from "@/components/workspace-provider";
import { api, fetcher } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import type { JiraBoard } from "@/lib/jira/types";
import { TRACKER_LABEL, type GithubProjectInfo, type TrackerKind } from "@/lib/tickets/types";
import type { ProjectView } from "@/lib/projects";
import { SCM_KINDS, SCM_LABEL, type ScmKind, type ScmRepoInfo } from "@/lib/scm/types";
import { WORKSPACES, workspaceLabel, workspaceOf, type WorkspaceId } from "@/lib/workspaces";

const NEW = "new";

interface RepoRow {
  provider: ScmKind;
  fullName: string;
  baseBranch: string;
  setupCommand: string;
  checkCommands: string;
  check?: { state: "running" | "ok" | "error"; message?: string };
}

interface Form {
  name: string;
  workspace: WorkspaceId;
  tracker: TrackerKind;
  jiraBoardId: number | null;
  jiraBoardName: string;
  githubProjectId: string | null;
  githubProjectTitle: string;
  githubProjectUrl: string;
  onlyMyTickets: boolean;
  repositories: RepoRow[];
}

const emptyRow = (provider: ScmKind = "github"): RepoRow => ({ provider, fullName: "", baseBranch: "main", setupCommand: "", checkCommands: "" });
const emptyForm = (workspace: WorkspaceId): Form => ({
  name: "",
  workspace,
  // Sihu (private) projects mostly live on GitHub.
  tracker: workspace === "sihu" ? "github" : "jira",
  jiraBoardId: null,
  jiraBoardName: "",
  githubProjectId: null,
  githubProjectTitle: "",
  githubProjectUrl: "",
  onlyMyTickets: true,
  repositories: [emptyRow()],
});
const PATH_PLACEHOLDER: Record<ScmKind, string> = { github: "owner/repo", gitlab: "group/subgroup/project" };

function toForm(p: ProjectView): Form {
  return {
    name: p.name,
    workspace: workspaceOf(p.workspace),
    tracker: p.tracker,
    jiraBoardId: p.jiraBoardId,
    jiraBoardName: p.jiraBoardName,
    githubProjectId: p.githubProjectId,
    githubProjectTitle: p.githubProjectTitle,
    githubProjectUrl: p.githubProjectUrl,
    onlyMyTickets: p.onlyMyTickets,
    repositories: p.repositories.length ? p.repositories.map((r) => ({ ...r })) : [emptyRow()],
  };
}

export function ProjectsManager() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { workspace } = useWorkspace();
  const projectsQ = useSWR<{ projects: ProjectView[] }>(`/api/projects?workspace=${workspace}`, fetcher, { revalidateOnFocus: false });
  const projects = projectsQ.data?.projects;

  const requested = params.get("id");
  const selectedId = requested ?? projects?.[0]?.id ?? NEW;
  const selected = projects?.find((p) => p.id === selectedId) ?? null;

  const select = (id: string) => router.replace(`${pathname}?id=${encodeURIComponent(id)}`, { scroll: false });

  if (!projects) {
    return (
      <div className="grid gap-6 md:grid-cols-[240px_1fr]">
        <Skeleton className="h-48" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  return (
    <div className="grid items-start gap-6 md:grid-cols-[240px_1fr]">
      <nav className="space-y-1 rounded-xl border bg-card p-2 shadow-xs">
        {projects.map((p) => (
          <button
            key={p.id}
            onClick={() => select(p.id)}
            className={cn(
              "flex w-full flex-col items-start rounded-md px-3 py-2 text-left hover:bg-muted",
              p.id === selectedId && "bg-muted font-medium",
            )}
          >
            <span className="w-full truncate text-sm">{p.name}</span>
            <span className="w-full truncate text-[11px] font-normal text-muted-foreground">
              {p.boardName ? `${TRACKER_LABEL[p.tracker]}: ${p.boardName}` : "no board"} · {p.repositories.length} repo{p.repositories.length === 1 ? "" : "s"}
              {p.repositories.some((r) => r.provider === "gitlab") ? (p.repositories.some((r) => r.provider === "github") ? " (GitHub + GitLab)" : " (GitLab)") : ""}
            </span>
          </button>
        ))}
        {projects.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">No project in the {workspaceLabel(workspace)} workspace yet.</p>}
        <Button variant={selectedId === NEW ? "secondary" : "ghost"} size="sm" className="w-full justify-start" onClick={() => select(NEW)}>
          <Plus /> New project
        </Button>
      </nav>

      {selectedId === NEW || selected ? (
        <ProjectEditor
          key={selectedId}
          project={selected}
          onSaved={async (p) => {
            await projectsQ.mutate();
            if (p.workspace !== workspace) router.replace(pathname); // moved to the other workspace
            else if (!selected) select(p.id);
          }}
          onDeleted={async () => {
            await projectsQ.mutate();
            router.replace(pathname);
          }}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Project not found.</p>
      )}
    </div>
  );
}

function ProjectEditor({
  project,
  onSaved,
  onDeleted,
}: {
  project: ProjectView | null;
  onSaved: (p: ProjectView) => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const { workspace } = useWorkspace();
  const [form, setForm] = useState<Form>(() => (project ? toForm(project) : emptyForm(workspace)));
  const [saving, setSaving] = useState(false);
  const [boards, setBoards] = useState<JiraBoard[] | null>(null);
  const [boardFilter, setBoardFilter] = useState("");
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [ghProjects, setGhProjects] = useState<GithubProjectInfo[] | null>(null);
  const [ghWarnings, setGhWarnings] = useState<string[]>([]);
  const [ghFilter, setGhFilter] = useState("");
  const [ghUrl, setGhUrl] = useState("");
  const [loadingGh, setLoadingGh] = useState(false);
  const [repos, setRepos] = useState<Partial<Record<ScmKind, ScmRepoInfo[]>>>({});
  const [loadingRepos, setLoadingRepos] = useState<ScmKind | null>(null);
  const [branches, setBranches] = useState<Record<string, string[]>>({});
  const branchKey = (r: { provider: ScmKind; fullName: string }) => `${r.provider}:${r.fullName.trim()}`;

  const setRepo = (i: number, patch: Partial<RepoRow>) =>
    setForm((f) => ({ ...f, repositories: f.repositories.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));
  const moveRepo = (i: number, dir: -1 | 1) =>
    setForm((f) => {
      const list = [...f.repositories];
      const j = i + dir;
      if (j < 0 || j >= list.length) return f;
      [list[i], list[j]] = [list[j], list[i]];
      return { ...f, repositories: list };
    });

  const loadBoards = async () => {
    setLoadingBoards(true);
    try {
      const r = await api<{ boards: JiraBoard[] }>("/api/jira/boards", { method: "POST", json: {} });
      setBoards(r.boards);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setLoadingBoards(false);
    }
  };

  const loadGithubProjects = async (url?: string) => {
    setLoadingGh(true);
    try {
      const r = await api<{ projects: GithubProjectInfo[]; warnings: string[] }>("/api/github/projects", { method: "POST", json: url ? { url } : {} });
      if (url) {
        const p = r.projects[0];
        if (p) pickGithubProject(p);
        setGhProjects((list) => (p && !(list ?? []).some((x) => x.id === p.id) ? [p, ...(list ?? [])] : list));
        setGhUrl("");
      } else {
        setGhProjects(r.projects);
        setGhWarnings(r.warnings);
        if (!r.projects.length) toast.warning("The GitHub token sees no project – create one on GitHub, or paste its URL below.");
      }
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setLoadingGh(false);
    }
  };

  const pickGithubProject = (p: GithubProjectInfo) =>
    setForm((f) => ({ ...f, githubProjectId: p.id, githubProjectTitle: p.title, githubProjectUrl: p.url, name: f.name || p.title }));

  const loadRepos = async (provider: ScmKind) => {
    setLoadingRepos(provider);
    try {
      const r = await api<{ repos: ScmRepoInfo[] }>("/api/scm/repos", { method: "POST", json: { provider } });
      setRepos((x) => ({ ...x, [provider]: r.repos }));
      if (!r.repos.length)
        toast.warning(
          provider === "github"
            ? "The GitHub token has no access to any repository (check its resource owner / SSO authorisation)."
            : "The GitLab token has no project with at least Developer access.",
        );
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setLoadingRepos(null);
    }
  };

  const loadBranches = async (row: { provider: ScmKind; fullName: string }) => {
    const repository = row.fullName.trim();
    if (!repository.includes("/") || branches[branchKey(row)]) return;
    try {
      const r = await api<{ branches: string[] }>("/api/scm/branches", { method: "POST", json: { provider: row.provider, repository } });
      setBranches((b) => ({ ...b, [branchKey(row)]: r.branches }));
    } catch {
      /* shown by "Check" */
    }
  };

  const checkRepo = async (i: number) => {
    const row = form.repositories[i];
    setRepo(i, { check: { state: "running" } });
    try {
      const r = await api<{ repo: ScmRepoInfo | null; baseBranch: string; baseBranchExists: boolean | null }>("/api/settings/test-scm", {
        method: "POST",
        json: { provider: row.provider, repository: row.fullName, baseBranch: row.baseBranch },
      });
      const problems: string[] = [];
      if (r.repo?.canPush === false) problems.push("no write access");
      if (r.baseBranchExists === false) problems.push(`branch “${r.baseBranch}” not found (default: ${r.repo?.defaultBranch})`);
      setRepo(i, {
        check: problems.length
          ? { state: "error", message: problems.join(" · ") }
          : {
              state: "ok",
              message: r.repo?.canPush === null ? `readable · ${r.baseBranch} · write access cannot be verified with this token` : `write access · ${r.baseBranch}`,
            },
      });
      void loadBranches(row);
    } catch (err) {
      setRepo(i, { check: { state: "error", message: (err as Error).message } });
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const payload = {
        name: form.name,
        workspace: form.workspace,
        tracker: form.tracker,
        jiraBoardId: form.jiraBoardId,
        jiraBoardName: form.jiraBoardName,
        githubProjectId: form.githubProjectId,
        githubProjectTitle: form.githubProjectTitle,
        githubProjectUrl: form.githubProjectUrl,
        onlyMyTickets: form.onlyMyTickets,
        repositories: form.repositories
          .filter((r) => r.fullName.trim())
          .map(({ provider, fullName, baseBranch, setupCommand, checkCommands }) => ({ provider, fullName, baseBranch, setupCommand, checkCommands })),
      };
      const saved = project
        ? await api<ProjectView>(`/api/projects/${project.id}`, { method: "PUT", json: payload })
        : await api<ProjectView>("/api/projects", { method: "POST", json: payload });
      toast.success(
        saved.workspace !== workspace ? `Project moved to the ${workspaceLabel(saved.workspace)} workspace` : project ? "Project saved" : "Project created",
      );
      setForm(toForm(saved));
      await onSaved(saved);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!project) return;
    const msg = project.changeCount
      ? `Delete project “${project.name}” and its ${project.changeCount} local spec draft(s)? Remote branches are not touched.`
      : `Delete project “${project.name}”?`;
    if (!window.confirm(msg)) return;
    try {
      await api(`/api/projects/${project.id}`, { method: "DELETE" });
      toast.success("Project deleted");
      await onDeleted();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const filteredBoards = useMemo(() => {
    const q = boardFilter.trim().toLowerCase();
    return (boards ?? []).filter((b) => !q || b.name.toLowerCase().includes(q) || (b.projectKey ?? "").toLowerCase().includes(q) || String(b.id) === q);
  }, [boards, boardFilter]);

  const filteredGh = useMemo(() => {
    const q = ghFilter.trim().toLowerCase();
    return (ghProjects ?? []).filter((p) => !q || p.title.toLowerCase().includes(q) || p.owner.toLowerCase().includes(q) || String(p.number) === q);
  }, [ghProjects, ghFilter]);

  return (
    <div className="space-y-6">
      <Section icon={FolderKanban} title={project ? project.name : "New project"} description="A project combines one ticket source – a Jira board or a GitHub Project – with one or more GitHub or GitLab repositories.">
        <Field label="Name">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. DeveloperHub" />
        </Field>
        <Field label="Workspace" hint="Dev holds work projects, Sihu private ones. Each workspace only shows its own projects.">
          <Select value={form.workspace} onValueChange={(v) => setForm({ ...form, workspace: workspaceOf(v) })}>
            <SelectTrigger className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WORKSPACES.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.label} · {w.description}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </Section>

      <Section
        icon={SquareKanban}
        title="Tickets"
        description={
          form.tracker === "github"
            ? "Issues (and draft issues) of a GitHub Project are the tickets – grouped by iteration if the project has an iteration field. The project's Status field follows the pipeline."
            : "Tickets are loaded live from this Jira board, grouped by sprint."
        }
      >
        <Field label="Ticket source">
          <div className="inline-flex rounded-md border p-0.5">
            {(["jira", "github"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setForm((f) => ({ ...f, tracker: t }))}
                className={cn("rounded px-3 py-1 text-sm", form.tracker === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
              >
                {t === "jira" ? "Jira board" : "GitHub Project"}
              </button>
            ))}
          </div>
        </Field>

        {form.tracker === "jira" ? (
          <Field label="Board" hint={form.jiraBoardId ? `Selected: ${form.jiraBoardName || "Board"} (#${form.jiraBoardId})` : "Load the boards of your Jira connection to choose one."}>
            <div className="space-y-2">
              <div className="flex gap-2">
                <Input value={boardFilter} onChange={(e) => setBoardFilter(e.target.value)} placeholder="Filter boards…" disabled={!boards} />
                <Button variant="outline" onClick={loadBoards} disabled={loadingBoards}>
                  {loadingBoards && <Loader2 className="animate-spin" />} Load boards
                </Button>
              </div>
              {boards && (
                <div className="max-h-56 overflow-y-auto rounded-md border">
                  {filteredBoards.length === 0 && <p className="p-3 text-xs text-muted-foreground">No boards found.</p>}
                  {filteredBoards.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, jiraBoardId: b.id, jiraBoardName: b.name, name: f.name || b.name }))}
                      className={cn(
                        "flex w-full items-center gap-2 border-b px-3 py-1.5 text-left text-sm last:border-b-0 hover:bg-muted",
                        form.jiraBoardId === b.id && "bg-muted font-medium",
                      )}
                    >
                      <span className="flex-1 truncate">{b.name}</span>
                      <span className="text-[11px] text-muted-foreground">
                        {b.projectKey ?? ""} · {b.type} · #{b.id}
                      </span>
                      {form.jiraBoardId === b.id && <CheckCircle2 className="size-4 text-primary" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Field>
        ) : (
          <Field
            label="GitHub Project"
            hint={
              form.githubProjectId
                ? `Selected: ${form.githubProjectTitle || "GitHub Project"}${form.githubProjectUrl ? ` · ${form.githubProjectUrl}` : ""}`
                : "Load the projects of the GitHub connection (Settings → GitHub). The token needs the project scope (classic token: project, or read:project for read-only) or the Projects permission."
            }
          >
            <div className="space-y-2">
              <div className="flex gap-2">
                <Input value={ghFilter} onChange={(e) => setGhFilter(e.target.value)} placeholder="Filter projects…" disabled={!ghProjects} />
                <Button variant="outline" onClick={() => void loadGithubProjects()} disabled={loadingGh}>
                  {loadingGh && <Loader2 className="animate-spin" />} Load projects
                </Button>
              </div>
              {ghProjects && (
                <div className="max-h-56 overflow-y-auto rounded-md border">
                  {filteredGh.length === 0 && <p className="p-3 text-xs text-muted-foreground">No projects found.</p>}
                  {filteredGh.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => pickGithubProject(p)}
                      className={cn(
                        "flex w-full items-center gap-2 border-b px-3 py-1.5 text-left text-sm last:border-b-0 hover:bg-muted",
                        form.githubProjectId === p.id && "bg-muted font-medium",
                        p.closed && "opacity-60",
                      )}
                    >
                      <span className="flex-1 truncate">{p.title}</span>
                      <span className="text-[11px] text-muted-foreground">
                        {p.owner} · #{p.number}
                        {p.closed ? " · closed" : ""}
                      </span>
                      {form.githubProjectId === p.id && <CheckCircle2 className="size-4 text-primary" />}
                    </button>
                  ))}
                </div>
              )}
              {ghWarnings.length > 0 && <p className="text-[11px] text-amber-700 dark:text-amber-400">Not every organization could be read: {ghWarnings.join(" · ")}</p>}
              <div className="flex gap-2">
                <Input
                  value={ghUrl}
                  onChange={(e) => setGhUrl(e.target.value)}
                  placeholder="…or paste the project URL, e.g. https://github.com/users/me/projects/2"
                  className="text-xs"
                />
                <Button variant="secondary" onClick={() => void loadGithubProjects(ghUrl)} disabled={loadingGh || !ghUrl.trim()}>
                  Use URL
                </Button>
              </div>
            </div>
          </Field>
        )}
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
          <Switch checked={form.onlyMyTickets} onCheckedChange={(v) => setForm({ ...form, onlyMyTickets: v })} className="mt-0.5" />
          <span className="space-y-0.5">
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <UserRound className="size-3.5" /> Only my tickets
            </span>
            <span className="block text-[11px] text-muted-foreground">
              {form.tracker === "github" ? (
                <>Show only issues assigned to the GitHub account of the token. Can be toggled in the workspace.</>
              ) : (
                <>
                  Show only issues assigned to the Jira account of the connection (<code>assignee = currentUser()</code>). Can be toggled in the workspace.
                </>
              )}
            </span>
          </span>
        </label>
      </Section>

      <Section
        icon={GitBranch}
        title="Repositories"
        description="GitHub and GitLab repositories can be mixed. The agent reads all repositories of the project and writes an OpenSpec change (and later the implementation) into every repository a ticket touches – the first one is the default target."
      >
        <div className="space-y-2">
          {form.repositories.map((r, i) => (
            <div key={i} className="space-y-1.5 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Select value={r.provider} onValueChange={(v) => setRepo(i, { provider: v as ScmKind, check: undefined })}>
                  <SelectTrigger className="w-28" title="Git hosting provider">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SCM_KINDS.map((k) => (
                      <SelectItem key={k} value={k}>
                        {SCM_LABEL[k]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  value={r.fullName}
                  onChange={(e) => setRepo(i, { fullName: e.target.value, check: undefined })}
                  onBlur={() => void loadBranches(r)}
                  placeholder={PATH_PLACEHOLDER[r.provider]}
                  list={`spechub-repos-${r.provider}`}
                  className="min-w-40 flex-1"
                />
                <Input
                  value={r.baseBranch}
                  onChange={(e) => setRepo(i, { baseBranch: e.target.value, check: undefined })}
                  placeholder="main"
                  list={`spechub-branches-${i}`}
                  className="w-32"
                  title="Base branch"
                />
                <datalist id={`spechub-branches-${i}`}>
                  {(branches[branchKey(r)] ?? []).map((b) => (
                    <option key={b} value={b} />
                  ))}
                </datalist>
                <Button variant="secondary" size="sm" onClick={() => void checkRepo(i)} disabled={!r.fullName.includes("/") || r.check?.state === "running"}>
                  {r.check?.state === "running" ? <Loader2 className="animate-spin" /> : <Plug />} Check
                </Button>
                <Button variant="ghost" size="icon-sm" onClick={() => moveRepo(i, -1)} disabled={i === 0} title="Move up">
                  <ArrowUp />
                </Button>
                <Button variant="ghost" size="icon-sm" onClick={() => moveRepo(i, 1)} disabled={i === form.repositories.length - 1} title="Move down">
                  <ArrowDown />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setForm((f) => ({ ...f, repositories: f.repositories.filter((_, j) => j !== i) }))}
                  title="Remove repository"
                >
                  <Trash2 />
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                {i === 0 && <span className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">default target</span>}
                <span className="text-muted-foreground">base branch: feature branches are created from it</span>
                {r.check?.state === "ok" && (
                  <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="size-3" /> {r.check.message}
                  </span>
                )}
                {r.check?.state === "error" && (
                  <span className="flex items-center gap-1 text-red-600">
                    <XCircle className="size-3 shrink-0" /> {r.check.message}
                  </span>
                )}
              </div>
              <details className="group rounded-md border bg-muted/20 px-2.5 py-1.5" open={!!(r.setupCommand || r.checkCommands)}>
                <summary className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted-foreground select-none">
                  <Hammer className="size-3" /> Implementation commands
                  <span className="font-normal">
                    {r.setupCommand || r.checkCommands ? "· configured" : "· auto-detected (package.json, Maven, Gradle, Go, Cargo, Python, Makefile)"}
                  </span>
                </summary>
                <div className="mt-2 grid gap-2 pb-1 sm:grid-cols-[1fr_2fr]">
                  <div className="space-y-1">
                    <Label className="text-[11px]">Setup (dependencies)</Label>
                    <Input
                      value={r.setupCommand}
                      onChange={(e) => setRepo(i, { setupCommand: e.target.value })}
                      placeholder="auto, e.g. npm ci"
                      className="font-mono text-xs"
                    />
                    <p className="text-[10px] text-muted-foreground">Runs before the agent starts, again only when lock files change.</p>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">Checks (verification gate) – one per line, optional “name: command”</Label>
                    <Textarea
                      value={r.checkCommands}
                      onChange={(e) => setRepo(i, { checkCommands: e.target.value })}
                      placeholder={"auto, e.g.\ntypecheck: npm run typecheck\nlint: npm run lint\ntest: npm test"}
                      rows={3}
                      className="font-mono text-xs"
                    />
                    <p className="text-[10px] text-muted-foreground">
                      SpecHub runs these after the agent (plus <code>openspec validate</code>) and lets the agent fix failures before pushing.
                    </p>
                  </div>
                </div>
              </details>
            </div>
          ))}
          {SCM_KINDS.map((k) => (
            <datalist key={k} id={`spechub-repos-${k}`}>
              {(repos[k] ?? []).map((r) => (
                <option key={r.fullName} value={r.fullName}>
                  {r.canPush === false ? "(read-only)" : ""}
                </option>
              ))}
            </datalist>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setForm((f) => ({ ...f, repositories: [...f.repositories, emptyRow(f.repositories.at(-1)?.provider)] }))}
            >
              <Plus /> Add repository
            </Button>
            {SCM_KINDS.map((k) => (
              <Button key={k} variant="ghost" size="sm" onClick={() => void loadRepos(k)} disabled={loadingRepos !== null}>
                {loadingRepos === k && <Loader2 className="animate-spin" />} Load {SCM_LABEL[k]} {k === "gitlab" ? "projects" : "repositories"}
              </Button>
            ))}
            {SCM_KINDS.filter((k) => repos[k]).map((k) => (
              <span key={k} className="text-[11px] text-muted-foreground">
                {repos[k]!.length} {SCM_LABEL[k]} repositories available
              </span>
            ))}
          </div>
        </div>
      </Section>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 className="animate-spin" /> : <Save />} {project ? "Save project" : "Create project"}
        </Button>
        {project && (
          <Button asChild variant="outline">
            <Link href={`/?project=${encodeURIComponent(project.id)}`}>Open in workspace</Link>
          </Button>
        )}
        <span className="flex-1" />
        {project && (
          <Button variant="ghost" className="text-red-600 hover:text-red-700" onClick={() => void remove()}>
            <Trash2 /> Delete project
          </Button>
        )}
      </div>
    </div>
  );
}

function Section({ icon: Icon, title, description, children }: { icon: typeof GitBranch; title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs">
      <div className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
          <Icon className="size-4" />
        </span>
        <div>
          <h2 className="font-semibold">{title}</h2>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
