"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { CheckCircle2, Loader2, Plug, Save, XCircle, Bot, GitBranch, SquareKanban, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, fetcher } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import type { PublicSettings } from "@/lib/settings";
import type { JiraBoard } from "@/lib/jira/types";

type TestState = { state: "idle" | "running" | "ok" | "error"; message?: string };

interface Form {
  jiraBaseUrl: string;
  jiraAuthType: "cloud" | "datacenter" | "crowd";
  jiraEmail: string;
  jiraToken: string;
  jiraBoardId: number | null;
  jiraBoardName: string;
  jiraAcceptanceField: string;
  githubApiUrl: string;
  githubToken: string;
  githubRepository: string;
  githubBaseBranch: string;
  llmProvider: string;
  llmModel: string;
  llmApiKey: string;
  llmBaseUrl: string;
  llmThinkingLevel: string;
  llmAwsRegion: string;
  llmAwsProfile: string;
}

const BEDROCK = "amazon-bedrock";
const BEDROCK_DEFAULT_MODEL = "eu.anthropic.claude-sonnet-4-6";

function toForm(s: PublicSettings): Form {
  return {
    jiraBaseUrl: s.jiraBaseUrl,
    jiraAuthType: s.jiraAuthType,
    jiraEmail: s.jiraEmail,
    jiraToken: "",
    jiraBoardId: s.jiraBoardId,
    jiraBoardName: s.jiraBoardName,
    jiraAcceptanceField: s.jiraAcceptanceField,
    githubApiUrl: s.githubApiUrl,
    githubToken: "",
    githubRepository: s.githubRepository,
    githubBaseBranch: s.githubBaseBranch || "main",
    llmProvider: s.llmProvider,
    llmModel: s.llmModel,
    llmApiKey: "",
    llmBaseUrl: s.llmBaseUrl,
    llmThinkingLevel: s.llmThinkingLevel || "medium",
    llmAwsRegion: s.llmAwsRegion,
    llmAwsProfile: s.llmAwsProfile,
  };
}

export function SettingsForm() {
  const settingsQ = useSWR<PublicSettings>("/api/settings", fetcher, { revalidateOnFocus: false });
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [jiraTest, setJiraTest] = useState<TestState>({ state: "idle" });
  const [ghTest, setGhTest] = useState<TestState>({ state: "idle" });
  const [llmTest, setLlmTest] = useState<TestState>({ state: "idle" });
  const [boards, setBoards] = useState<JiraBoard[] | null>(null);
  const [boardFilter, setBoardFilter] = useState("");
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [repos, setRepos] = useState<{ fullName: string; defaultBranch: string; canPush: boolean; private: boolean }[] | null>(null);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);

  // Initialise the form once the settings are loaded (state adjustment during render).
  if (settingsQ.data && !form) setForm(toForm(settingsQ.data));

  const providersQ = useSWR<{ providers: string[]; models: { id: string; name: string; reasoning: boolean }[] }>(
    `/api/llm/models?provider=${encodeURIComponent(form?.llmProvider ?? "")}`,
    fetcher,
    { revalidateOnFocus: false, keepPreviousData: true },
  );

  const s = settingsQ.data;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const jiraBody = () => ({
    jiraBaseUrl: form?.jiraBaseUrl,
    jiraAuthType: form?.jiraAuthType,
    jiraEmail: form?.jiraEmail,
    jiraToken: form?.jiraToken,
  });
  const ghBody = () => ({
    githubApiUrl: form?.githubApiUrl,
    githubToken: form?.githubToken,
    githubRepository: form?.githubRepository,
    githubBaseBranch: form?.githubBaseBranch,
  });

  const save = async (silent = false) => {
    if (!form) return false;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = { ...form };
      // Blank secret fields mean "keep the stored value".
      for (const k of ["jiraToken", "githubToken", "llmApiKey"] as const) if (!form[k]) delete payload[k];
      const updated = await api<PublicSettings>("/api/settings", { method: "PUT", json: payload });
      await settingsQ.mutate(updated, { revalidate: false });
      setForm(toForm(updated));
      if (!silent) toast.success("Settings saved");
      return true;
    } catch (err) {
      toast.error((err as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const testJira = async () => {
    setJiraTest({ state: "running" });
    try {
      const r = await api<{ user: string; email: string | null }>("/api/settings/test-jira", { method: "POST", json: jiraBody() });
      setJiraTest({ state: "ok", message: `Connected as ${r.user}${r.email ? ` (${r.email})` : ""}` });
      void loadBoards();
    } catch (err) {
      setJiraTest({ state: "error", message: (err as Error).message });
    }
  };

  const loadBoards = async () => {
    setLoadingBoards(true);
    try {
      const r = await api<{ boards: JiraBoard[] }>("/api/jira/boards", { method: "POST", json: jiraBody() });
      setBoards(r.boards);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setLoadingBoards(false);
    }
  };

  const testGithub = async () => {
    setGhTest({ state: "running" });
    try {
      const r = await api<{
        login: string;
        repo: { fullName: string; defaultBranch: string; canPush: boolean } | null;
        baseBranch: string;
        baseBranchExists: boolean | null;
      }>("/api/settings/test-github", { method: "POST", json: ghBody() });
      const parts = [`Authenticated as ${r.login}`];
      let ok = true;
      if (r.repo) {
        parts.push(`repository ${r.repo.fullName} (${r.repo.canPush ? "write access" : "NO write access"})`);
        if (!r.repo.canPush) ok = false;
        if (r.baseBranchExists === false) {
          parts.push(`base branch “${r.baseBranch}” not found (default: ${r.repo.defaultBranch})`);
          ok = false;
        }
      }
      setGhTest({ state: ok ? "ok" : "error", message: parts.join(" · ") });
      void loadRepos();
      if (form?.githubRepository) void loadBranches(form.githubRepository);
    } catch (err) {
      setGhTest({ state: "error", message: (err as Error).message });
    }
  };

  const loadRepos = async () => {
    setLoadingRepos(true);
    try {
      const r = await api<{ repos: typeof repos }>("/api/github/repos", { method: "POST", json: ghBody() });
      setRepos(r.repos);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setLoadingRepos(false);
    }
  };

  const loadBranches = async (repository: string) => {
    try {
      const r = await api<{ branches: string[] }>("/api/github/branches", { method: "POST", json: { ...ghBody(), repository } });
      setBranches(r.branches);
    } catch {
      setBranches([]);
    }
  };

  const testLlm = async () => {
    setLlmTest({ state: "running" });
    if (!(await save(true))) {
      setLlmTest({ state: "idle" });
      return;
    }
    try {
      const r = await api<{ model: string; reply: string; ms: number }>("/api/settings/test-llm", { method: "POST" });
      setLlmTest({ state: "ok", message: `${r.model} replied “${r.reply}” in ${r.ms} ms` });
    } catch (err) {
      setLlmTest({ state: "error", message: (err as Error).message });
    }
  };

  const filteredBoards = useMemo(() => {
    const q = boardFilter.trim().toLowerCase();
    return (boards ?? []).filter((b) => !q || b.name.toLowerCase().includes(q) || (b.projectKey ?? "").toLowerCase().includes(q) || String(b.id) === q);
  }, [boards, boardFilter]);

  if (!form || !s) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const models = providersQ.data?.models ?? [];
  const modelKnown = models.some((m) => m.id === form.llmModel);

  return (
    <div className="space-y-6 pb-24">
      <Alert>
        <ShieldAlert />
        <AlertDescription>
          The PoC has no user authentication. Tokens are stored encrypted on the server and never sent back to the browser – run SpecHub only locally or
          behind a protected company network.
        </AlertDescription>
      </Alert>

      {/* Jira */}
      <Section icon={SquareKanban} title="Jira" description="Connection used to load boards, sprints and tickets (read-only).">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Jira base URL" hint="e.g. https://your-company.atlassian.net or https://jira.example.com">
            <Input value={form.jiraBaseUrl} onChange={(e) => set("jiraBaseUrl", e.target.value)} placeholder="https://your-company.atlassian.net" />
          </Field>
          <Field label="Authentication">
            <Select value={form.jiraAuthType} onValueChange={(v) => set("jiraAuthType", v as Form["jiraAuthType"])}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="cloud">Basic – e-mail/username + API token or password (Jira Cloud, Server)</SelectItem>
                <SelectItem value="datacenter">Jira Server / Data Center – Personal Access Token (Bearer)</SelectItem>
                <SelectItem value="crowd">Crowd SSO session cookie (crowd.token_key) – behind SSO proxy</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {form.jiraAuthType === "cloud" && (
            <Field label="E-mail / username">
              <Input value={form.jiraEmail} onChange={(e) => set("jiraEmail", e.target.value)} placeholder="you@company.com" autoComplete="off" />
            </Field>
          )}
          <Field
            label={form.jiraAuthType === "cloud" ? "API token / password" : form.jiraAuthType === "crowd" ? "Crowd session cookie (crowd.token_key)" : "Personal access token"}
            hint={
              form.jiraAuthType === "crowd"
                ? s.hasJiraToken
                  ? "A cookie is stored – leave blank to keep it. Browser DevTools → Application → Cookies → crowd.token_key. Expires with your browser session."
                  : "Browser DevTools → Application → Cookies → crowd.token_key. This is a temporary SSO session cookie, not a durable token."
                : s.hasJiraToken
                  ? "A token is stored – leave blank to keep it."
                  : undefined
            }
          >
            <Input type="password" value={form.jiraToken} onChange={(e) => set("jiraToken", e.target.value)} placeholder={s.hasJiraToken ? "•••••••• (stored)" : ""} autoComplete="new-password" />
          </Field>
        </div>
        <TestRow label="Test connection" state={jiraTest} onTest={testJira} />

        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Board" hint={form.jiraBoardId ? `Selected: ${form.jiraBoardName || "Board"} (#${form.jiraBoardId})` : "Test the connection or load boards to choose one."}>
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
                      onClick={() => setForm((f) => (f ? { ...f, jiraBoardId: b.id, jiraBoardName: b.name } : f))}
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
          <Field label="Acceptance criteria field (optional)" hint="Custom field id like customfield_10035. If empty, a field named “Acceptance Criteria”/“Akzeptanzkriterien” is detected automatically.">
            <Input value={form.jiraAcceptanceField} onChange={(e) => set("jiraAcceptanceField", e.target.value)} placeholder="customfield_10035" />
          </Field>
        </div>
      </Section>

      {/* GitHub */}
      <Section icon={GitBranch} title="GitHub" description="Repository the agent analyses and where feature branches with the OpenSpec files are created.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="GitHub token" hint={s.hasGithubToken ? "A token is stored – leave blank to keep it." : "Fine-grained PAT with Contents: read & write on the repository."}>
            <Input type="password" value={form.githubToken} onChange={(e) => set("githubToken", e.target.value)} placeholder={s.hasGithubToken ? "•••••••• (stored)" : "github_pat_…"} autoComplete="new-password" />
          </Field>
          <Field label="API URL (optional)" hint="Only for GitHub Enterprise Server, e.g. https://github.example.com/api/v3">
            <Input value={form.githubApiUrl} onChange={(e) => set("githubApiUrl", e.target.value)} placeholder="https://api.github.com" />
          </Field>
          <Field label="Repository" hint="owner/repo">
            <div className="flex gap-2">
              <Input
                value={form.githubRepository}
                onChange={(e) => set("githubRepository", e.target.value)}
                onBlur={() => form.githubRepository.includes("/") && void loadBranches(form.githubRepository)}
                placeholder="my-org/my-repo"
                list="spechub-repos"
              />
              <Button variant="outline" onClick={loadRepos} disabled={loadingRepos}>
                {loadingRepos && <Loader2 className="animate-spin" />} Load
              </Button>
            </div>
            <datalist id="spechub-repos">
              {(repos ?? []).map((r) => (
                <option key={r.fullName} value={r.fullName}>
                  {r.canPush ? "" : "(read-only)"}
                </option>
              ))}
            </datalist>
            {repos && <p className="mt-1 text-[11px] text-muted-foreground">{repos.length} repositories available – start typing to pick one.</p>}
          </Field>
          <Field label="Base branch" hint="Feature branches are created from this branch.">
            <Input value={form.githubBaseBranch} onChange={(e) => set("githubBaseBranch", e.target.value)} placeholder="main" list="spechub-branches" />
            <datalist id="spechub-branches">
              {branches.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </Field>
        </div>
        <TestRow label="Test connection" state={ghTest} onTest={testGithub} />
      </Section>

      {/* LLM */}
      <Section icon={Bot} title="LLM (Pi agent)" description="Model used by the spec agent. Leave empty to use the server defaults (LLM_PROVIDER / LLM_MODEL / provider API key env vars).">
        {(s.serverLlm.provider || s.serverLlm.model) && (
          <p className="text-xs text-muted-foreground">
            Server default: <code>{s.serverLlm.provider ?? "–"}</code> / <code>{s.serverLlm.model ?? "–"}</code>
            {s.serverLlm.hasApiKey ? " (API key configured)" : ""}
          </p>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Provider">
            <Select value={form.llmProvider || "__server"} onValueChange={(v) =>
                setForm((f) =>
                  f
                    ? {
                        ...f,
                        llmProvider: v === "__server" ? "" : v,
                        llmModel: v === BEDROCK ? BEDROCK_DEFAULT_MODEL : "",
                        llmAwsRegion: v === BEDROCK && !f.llmAwsRegion ? "eu-central-1" : f.llmAwsRegion,
                      }
                    : f,
                )
              }>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select provider" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__server">Server default</SelectItem>
                {(providersQ.data?.providers ?? []).map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Model" hint={form.llmProvider === "openai-compatible" ? "Model name as expected by your endpoint." : "Pick a model or type any model id."}>
            <Input value={form.llmModel} onChange={(e) => set("llmModel", e.target.value)} list="spechub-models" placeholder={models[0]?.id ?? "model id"} disabled={!form.llmProvider} />
            <datalist id="spechub-models">
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.reasoning ? " · reasoning" : ""}
                </option>
              ))}
            </datalist>
            {form.llmModel && form.llmProvider && form.llmProvider !== "openai-compatible" && !modelKnown && models.length > 0 && (
              <p className="mt-1 text-[11px] text-amber-600">Unknown model id for this provider – it will be used with the provider&apos;s default API settings.</p>
            )}
          </Field>
          {form.llmProvider === BEDROCK ? (
            <>
              <Field label="AWS region" hint="Region of the Bedrock runtime, e.g. eu-central-1. Use eu.* model ids (cross-region inference profiles) for EU regions.">
                <Input value={form.llmAwsRegion} onChange={(e) => set("llmAwsRegion", e.target.value)} placeholder={s.serverLlm.awsRegion ?? "eu-central-1"} />
              </Field>
              <Field label="AWS profile (optional)" hint="Named profile from ~/.aws/config (incl. SSO). Empty = default AWS credential chain (env keys, AWS_PROFILE, IAM role).">
                <Input value={form.llmAwsProfile} onChange={(e) => set("llmAwsProfile", e.target.value)} placeholder="default" />
              </Field>
              <Field
                label="Bedrock API key (optional)"
                hint={
                  s.hasLlmApiKey
                    ? "A key is stored – leave blank to keep it."
                    : `Alternative to IAM credentials (sent as bearer token). ${s.serverLlm.hasAwsCredentials ? "AWS credentials detected in the server environment." : "No AWS credentials detected in the server environment."}`
                }
              >
                <Input type="password" value={form.llmApiKey} onChange={(e) => set("llmApiKey", e.target.value)} placeholder={s.hasLlmApiKey ? "•••••••• (stored)" : ""} autoComplete="new-password" />
              </Field>
            </>
          ) : (
            <>
            <Field label="API key" hint={s.hasLlmApiKey ? "A key is stored – leave blank to keep it." : "Optional if the provider key is set as environment variable (e.g. ANTHROPIC_API_KEY)."}>
              <Input type="password" value={form.llmApiKey} onChange={(e) => set("llmApiKey", e.target.value)} placeholder={s.hasLlmApiKey ? "•••••••• (stored)" : ""} autoComplete="new-password" disabled={!form.llmProvider} />
            </Field>
            <Field label="Base URL (optional)" hint="Override for proxies / gateways; required for openai-compatible.">
              <Input value={form.llmBaseUrl} onChange={(e) => set("llmBaseUrl", e.target.value)} placeholder="https://…/v1" disabled={!form.llmProvider} />
            </Field>
            </>
          )}
          <Field label="Thinking level" hint="Only used for reasoning models.">
            <Select value={form.llmThinkingLevel} onValueChange={(v) => set("llmThinkingLevel", v)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["off", "minimal", "low", "medium", "high", "xhigh"].map((l) => (
                  <SelectItem key={l} value={l}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <TestRow label="Save & test model" state={llmTest} onTest={testLlm} />
      </Section>

      <div className="fixed right-0 bottom-0 left-0 border-t bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-end gap-3 px-6 py-3">
          <span className="text-xs text-muted-foreground">Secrets left blank keep their stored value.</span>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />} Save settings
          </Button>
        </div>
      </div>
    </div>
  );
}

function Section({ icon: Icon, title, description, children }: { icon: typeof Bot; title: string; description: string; children: React.ReactNode }) {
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

function TestRow({ label, state, onTest }: { label: string; state: TestState; onTest: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="secondary" size="sm" onClick={onTest} disabled={state.state === "running"}>
        {state.state === "running" ? <Loader2 className="animate-spin" /> : <Plug />} {label}
      </Button>
      {state.state === "ok" && (
        <span className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="size-3.5" /> {state.message}
        </span>
      )}
      {state.state === "error" && (
        <span className="flex items-center gap-1 text-xs text-red-600">
          <XCircle className="size-3.5 shrink-0" /> {state.message}
        </span>
      )}
    </div>
  );
}
