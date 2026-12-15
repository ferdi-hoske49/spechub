"use client";

import { useWorkspace } from "@/components/workspace-provider";
import { useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { CheckCircle2, Loader2, Plug, Save, XCircle, Bot, GitBranch, GitMerge, SquareKanban, ShieldAlert, Hammer, GitPullRequest, FolderGit2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, fetcher } from "@/lib/client/api";
import type { PublicSettings } from "@/lib/settings";
import type { SkillView } from "@/lib/review/types";

type TestState = { state: "idle" | "running" | "ok" | "error"; message?: string };

interface Form {
  jiraBaseUrl: string;
  jiraAuthType: "cloud" | "datacenter" | "crowd";
  jiraEmail: string;
  jiraToken: string;
  jiraAcceptanceField: string;
  localReposDir: string;
  jiraSyncStatus: boolean;
  jiraStatusTodo: string;
  jiraStatusInProgress: string;
  jiraStatusReview: string;
  jiraStatusDone: string;
  githubApiUrl: string;
  githubToken: string;
  gitlabBaseUrl: string;
  gitlabToken: string;
  llmProvider: string;
  llmModel: string;
  llmApiKey: string;
  llmBaseUrl: string;
  llmThinkingLevel: string;
  llmAwsRegion: string;
  llmAwsProfile: string;
  agentEngine: PublicSettings["agentEngine"];
  claudeAuthType: PublicSettings["claudeAuthType"];
  claudeToken: string;
  claudeModel: string;
  claudeBaseUrl: string;
  implSandbox: boolean;
  implAllowedDomains: string;
  reviewModel: string;
  reviewThinkingLevel: string;
  reviewSkill: string;
  reviewSkillDirs: string;
}

// Same defaults as the server (src/lib/settings.ts JIRA_DEFAULT_STATUS) – shown as placeholders.
const JIRA_STATUS_DEFAULT = { todo: "To Do, Ready, Open", inProgress: "In Progress", review: "In Review, Review, Code Review", done: "Done, Closed, Resolved" };
const BEDROCK = "amazon-bedrock";
const BEDROCK_DEFAULT_MODEL = "eu.anthropic.claude-sonnet-4-6";
const CLAUDE_SDK = "claude-agent-sdk";
const CLAUDE_DEFAULT_MODEL = "claude-opus-5-5";
const REVIEW_DEFAULT_MODEL = "claude-opus-5-5";
const REVIEW_DEFAULT_SKILL = "code-review";

function toForm(s: PublicSettings): Form {
  return {
    jiraBaseUrl: s.jiraBaseUrl,
    jiraAuthType: s.jiraAuthType,
    jiraEmail: s.jiraEmail,
    jiraToken: "",
    jiraAcceptanceField: s.jiraAcceptanceField,
    localReposDir: s.localReposDir,
    jiraSyncStatus: s.jiraSyncStatus,
    jiraStatusTodo: s.jiraStatusTodo,
    jiraStatusInProgress: s.jiraStatusInProgress,
    jiraStatusReview: s.jiraStatusReview,
    jiraStatusDone: s.jiraStatusDone,
    githubApiUrl: s.githubApiUrl,
    githubToken: "",
    gitlabBaseUrl: s.gitlabBaseUrl,
    gitlabToken: "",
    llmProvider: s.llmProvider,
    llmModel: s.llmModel,
    llmApiKey: "",
    llmBaseUrl: s.llmBaseUrl,
    llmThinkingLevel: s.llmThinkingLevel || "high",
    llmAwsRegion: s.llmAwsRegion,
    llmAwsProfile: s.llmAwsProfile,
    agentEngine: s.agentEngine,
    claudeAuthType: s.claudeAuthType,
    claudeToken: "",
    claudeModel: s.claudeModel,
    claudeBaseUrl: s.claudeBaseUrl,
    implSandbox: s.implSandbox,
    implAllowedDomains: s.implAllowedDomains,
    reviewModel: s.reviewModel,
    reviewThinkingLevel: s.reviewThinkingLevel || "high",
    reviewSkill: s.reviewSkill,
    reviewSkillDirs: s.reviewSkillDirs,
  };
}

/** Every workspace has its own connections and agent configuration – the form starts over when the workspace changes. */
export function SettingsForm() {
  const { workspace } = useWorkspace();
  return <SettingsFormFor key={workspace} />;
}

function SettingsFormFor() {
  const { workspace } = useWorkspace();
  const settingsQ = useSWR<PublicSettings>("/api/settings", fetcher, { revalidateOnFocus: false });
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [jiraTest, setJiraTest] = useState<TestState>({ state: "idle" });
  const [ghTest, setGhTest] = useState<TestState>({ state: "idle" });
  const [glTest, setGlTest] = useState<TestState>({ state: "idle" });
  const [llmTest, setLlmTest] = useState<TestState>({ state: "idle" });
  const [localTest, setLocalTest] = useState<TestState>({ state: "idle" });

  // Initialise the form once the settings are loaded (state adjustment during render).
  if (settingsQ.data && !form) setForm(toForm(settingsQ.data));

  const isClaude = form?.agentEngine === CLAUDE_SDK;
  const providersQ = useSWR<{ engines: { id: string; label: string }[]; providers: string[]; models: { id: string; name: string; reasoning: boolean }[] }>(
    form ? `/api/llm/models?engine=${form.agentEngine}&provider=${encodeURIComponent(form.llmProvider ?? "")}` : null,
    fetcher,
    { revalidateOnFocus: false, keepPreviousData: true },
  );

  const claudeModelsQ = useSWR<{ models: { id: string; name: string }[] }>("/api/llm/models?engine=claude-agent-sdk", fetcher, { revalidateOnFocus: false });
  const skillsQ = useSWR<{ skills: SkillView[] }>("/api/reviews/skills", fetcher, { revalidateOnFocus: false });
  const s = settingsQ.data;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const jiraBody = () => ({
    jiraBaseUrl: form?.jiraBaseUrl,
    jiraAuthType: form?.jiraAuthType,
    jiraEmail: form?.jiraEmail,
    jiraToken: form?.jiraToken,
  });
  const ghBody = () => ({ provider: "github", url: form?.githubApiUrl, token: form?.githubToken });
  const glBody = () => ({ provider: "gitlab", url: form?.gitlabBaseUrl, token: form?.gitlabToken });

  const save = async (silent = false) => {
    if (!form) return false;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = { ...form };
      // Blank secret fields mean "keep the stored value".
      for (const k of ["jiraToken", "githubToken", "gitlabToken", "llmApiKey", "claudeToken"] as const) if (!form[k]) delete payload[k];
      const updated = await api<PublicSettings>("/api/settings", { method: "PUT", json: payload });
      await settingsQ.mutate(updated, { revalidate: false });
      void skillsQ.mutate(); // skill directories may have changed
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
    } catch (err) {
      setJiraTest({ state: "error", message: (err as Error).message });
    }
  };

  const testGithub = async () => {
    setGhTest({ state: "running" });
    try {
      const r = await api<{ login: string }>("/api/settings/test-scm", { method: "POST", json: ghBody() });
      setGhTest({ state: "ok", message: `Authenticated as ${r.login}` });
    } catch (err) {
      setGhTest({ state: "error", message: (err as Error).message });
    }
  };

  const testGitlab = async () => {
    setGlTest({ state: "running" });
    try {
      const r = await api<{ login: string }>("/api/settings/test-scm", { method: "POST", json: glBody() });
      setGlTest({ state: "ok", message: `Authenticated as ${r.login}` });
    } catch (err) {
      setGlTest({ state: "error", message: (err as Error).message });
    }
  };

  const testLocal = async () => {
    setLocalTest({ state: "running" });
    try {
      const r = await api<{ root: string; repos: { dir: string; remotes: string[] }[] }>("/api/settings/test-local", { method: "POST", json: { dir: form?.localReposDir ?? "" } });
      const names = r.repos.map((x) => x.dir.slice(r.root.length + 1) || x.dir);
      setLocalTest({
        state: r.repos.length ? "ok" : "error",
        message: r.repos.length ? `${r.repos.length} clone${r.repos.length === 1 ? "" : "s"} found: ${names.slice(0, 6).join(", ")}${names.length > 6 ? ", …" : ""}` : `No git repositories found below ${r.root}`,
      });
    } catch (err) {
      setLocalTest({ state: "error", message: (err as Error).message });
    }
  };

  const testLlm = async () => {
    setLlmTest({ state: "running" });
    if (!(await save(true))) {
      setLlmTest({ state: "idle" });
      return;
    }
    try {
      const r = await api<{ model: string; reply: string; ms: number; detail: string | null }>("/api/settings/test-llm", { method: "POST" });
      setLlmTest({ state: "ok", message: `${r.model} replied “${r.reply}” in ${r.ms} ms${r.detail ? ` (${r.detail})` : ""}` });
    } catch (err) {
      setLlmTest({ state: "error", message: (err as Error).message });
    }
  };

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
  const engines = providersQ.data?.engines ?? [
    { id: "pi", label: "Pi agent (multi-provider)" },
    { id: CLAUDE_SDK, label: "Claude Agent SDK" },
  ];

  // Claude credentials are shared by the spec agent (Claude engine) and the implementation stage.
  const claudeCredentials = (
    <>
          <Field label="Authentication">
            <Select value={form.claudeAuthType} onValueChange={(v) => set("claudeAuthType", v as Form["claudeAuthType"])}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="api-key">Anthropic API key (Claude Console, sk-ant-api…)</SelectItem>
                <SelectItem value="oauth-token">Claude OAuth token (claude setup-token, sk-ant-oat…)</SelectItem>
                <SelectItem value="environment">Server environment (env vars / local claude login)</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {form.claudeAuthType !== "environment" ? (
            <Field
              label={form.claudeAuthType === "api-key" ? "API key" : "OAuth token"}
              hint={
                s.hasClaudeToken
                  ? "A credential is stored – leave blank to keep it."
                  : form.claudeAuthType === "api-key"
                    ? `Key of your organisation's Claude Console workspace.${s.serverClaude.hasApiKey ? " ANTHROPIC_API_KEY is set on the server and is used if left empty." : ""}`
                    : `Run \`claude setup-token\` with your Team/Enterprise account and paste the token.${s.serverClaude.hasOauthToken ? " CLAUDE_CODE_OAUTH_TOKEN is set on the server and is used if left empty." : ""}`
              }
            >
              <Input
                type="password"
                value={form.claudeToken}
                onChange={(e) => set("claudeToken", e.target.value)}
                placeholder={s.hasClaudeToken ? "•••••••• (stored)" : form.claudeAuthType === "api-key" ? "sk-ant-api…" : "sk-ant-oat…"}
                autoComplete="new-password"
              />
            </Field>
          ) : (
            <Field label="Credentials" hint="The Claude Code subprocess inherits the server environment (ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_CODE_USE_BEDROCK, …).">
              <p className="pt-2 text-xs text-muted-foreground">
                Detected: {s.serverClaude.hasApiKey ? "ANTHROPIC_API_KEY" : ""}
                {s.serverClaude.hasApiKey && s.serverClaude.hasOauthToken ? ", " : ""}
                {s.serverClaude.hasOauthToken ? "CLAUDE_CODE_OAUTH_TOKEN" : ""}
                {!s.serverClaude.hasApiKey && !s.serverClaude.hasOauthToken ? "no Claude credentials in env" : ""}
              </p>
            </Field>
          )}
          <Field label="Base URL (optional)" hint="ANTHROPIC_BASE_URL – only for an LLM gateway / proxy in front of the Anthropic API.">
            <Input value={form.claudeBaseUrl} onChange={(e) => set("claudeBaseUrl", e.target.value)} placeholder="https://api.anthropic.com" />
          </Field>
    </>
  );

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
      <Section icon={SquareKanban} title="Jira" description="Connection used to load boards, sprints and tickets. Boards are selected per project – a project can use a GitHub Project instead.">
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
          <Field label="Acceptance criteria field (optional)" hint="Custom field id like customfield_10035. If empty, a field named “Acceptance Criteria”/“Akzeptanzkriterien” is detected automatically.">
            <Input value={form.jiraAcceptanceField} onChange={(e) => set("jiraAcceptanceField", e.target.value)} placeholder="customfield_10035" />
          </Field>
        </div>

      </Section>

      {/* GitHub */}
      <Section icon={GitBranch} title="GitHub" description="Token used to read the project repositories, to create feature branches with the OpenSpec files and – for projects with a GitHub Project as ticket source – to read its issues and move their status. Repositories and the GitHub Project are configured per project.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="GitHub token" hint={s.hasGithubToken ? "A token is stored – leave blank to keep it." : "Fine-grained PAT (resource owner = the organisation that owns the repositories) with Contents: read & write, or a classic PAT with repo scope. GitHub Projects as ticket source: classic PAT with the project scope (read:project for read-only), or the Projects permission of a fine-grained token / organisation."}>
            <Input type="password" value={form.githubToken} onChange={(e) => set("githubToken", e.target.value)} placeholder={s.hasGithubToken ? "•••••••• (stored)" : "github_pat_…"} autoComplete="new-password" />
          </Field>
          <Field label="API URL (optional)" hint="Only for GitHub Enterprise Server, e.g. https://github.example.com/api/v3">
            <Input value={form.githubApiUrl} onChange={(e) => set("githubApiUrl", e.target.value)} placeholder="https://api.github.com" />
          </Field>
        </div>
        <TestRow label="Test connection" state={ghTest} onTest={testGithub} />
      </Section>

      {/* Ticket status sync (Jira boards and GitHub Projects) */}
      <Section
        icon={SquareKanban}
        title="Ticket status"
        description="How SpecHub moves tickets in their source – Jira (transitions) or a GitHub Project (its Status field) – while they go through the pipeline."
      >
        <div className="space-y-3">
          <SwitchRow
            label="Move tickets along with the pipeline"
            hint="Specs published or implementing → In Progress · implemented / pull request open → Review · merged → Done. Each ticket is moved once per stage; a ticket you move by hand stays where it is until the pipeline reaches the next stage. Jira: needs permission to transition issues. GitHub Projects: sets the project's Status field (needs the project scope); “In progress” matches “In Progress”, “Todo” matches “To Do”."
            checked={form.jiraSyncStatus}
            onChange={(v) => set("jiraSyncStatus", v)}
          />
          {form.jiraSyncStatus && (
            <div className="grid gap-4 md:grid-cols-4">
              <Field label="To Do" hint="Only used when you move a ticket back to Ticket by hand.">
                <Input value={form.jiraStatusTodo} onChange={(e) => set("jiraStatusTodo", e.target.value)} placeholder={JIRA_STATUS_DEFAULT.todo} />
              </Field>
              <Field label="In Progress" hint="Status name(s), comma separated – the first one the ticket can move to is used.">
                <Input value={form.jiraStatusInProgress} onChange={(e) => set("jiraStatusInProgress", e.target.value)} placeholder={JIRA_STATUS_DEFAULT.inProgress} />
              </Field>
              <Field label="Review">
                <Input value={form.jiraStatusReview} onChange={(e) => set("jiraStatusReview", e.target.value)} placeholder={JIRA_STATUS_DEFAULT.review} />
              </Field>
              <Field label="Done">
                <Input value={form.jiraStatusDone} onChange={(e) => set("jiraStatusDone", e.target.value)} placeholder={JIRA_STATUS_DEFAULT.done} />
              </Field>
            </div>
          )}
        </div>
      </Section>

      {/* GitLab */}
      <Section icon={GitMerge} title="GitLab" description="Optional – for projects whose repositories live on GitLab (gitlab.com or self-managed). Repositories are configured per project.">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="GitLab URL" hint="Instance URL without /api/v4, e.g. https://gitlab.com or https://gitlab.example.com">
            <Input value={form.gitlabBaseUrl} onChange={(e) => set("gitlabBaseUrl", e.target.value)} placeholder="https://gitlab.com" />
          </Field>
          <Field
            label="Access token"
            hint={
              s.hasGitlabToken
                ? "A token is stored – leave blank to keep it."
                : "Personal (or group/project) access token with scope “api” and at least Developer role on the projects."
            }
          >
            <Input
              type="password"
              value={form.gitlabToken}
              onChange={(e) => set("gitlabToken", e.target.value)}
              placeholder={s.hasGitlabToken ? "•••••••• (stored)" : "glpat-…"}
              autoComplete="new-password"
            />
          </Field>
        </div>
        <TestRow label="Test connection" state={glTest} onTest={testGitlab} />
      </Section>

      {/* LLM */}
      <Section
        icon={Bot}
        title="Spec agent"
        description="Engine, model and thinking level for generating and refining specs. The tools, prompts and validation are the same for every engine. The implementation has its own model below."
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field
            label="Agent engine"
            hint={
              isClaude
                ? "Claude Code harness as a library – authenticate with an Anthropic API key or a Claude OAuth token (Team / Enterprise)."
                : "Pi agent: many providers (Bedrock, Anthropic, OpenAI, Google, OpenAI-compatible, …)."
            }
          >
            <Select value={form.agentEngine} onValueChange={(v) => set("agentEngine", v as Form["agentEngine"])}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {engines.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {e.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>

        {isClaude ? (
        <div className="grid gap-4 md:grid-cols-2">
          {claudeCredentials}
          <Field label="Model" hint="Pick a model or type any Claude model id or alias (opus, sonnet, haiku).">
            <Input value={form.claudeModel} onChange={(e) => set("claudeModel", e.target.value)} list="spechub-claude-models" placeholder={CLAUDE_DEFAULT_MODEL} />
            <datalist id="spechub-claude-models">
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </datalist>
          </Field>
          <ThinkingField value={form.llmThinkingLevel} onChange={(v) => set("llmThinkingLevel", v)} hint="Mapped to Claude's effort level (off/minimal → low)." />
        </div>
        ) : (
        <>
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
          <ThinkingField value={form.llmThinkingLevel} onChange={(v) => set("llmThinkingLevel", v)} hint="Only used for reasoning models." />
        </div>
        </>
        )}
        <TestRow label="Save & test model" state={llmTest} onTest={testLlm} />
      </Section>

      {/* Local repositories */}
      <Section
        icon={FolderGit2}
        title="Local repositories"
        description="Folder with your local clones of this workspace's repositories. The Implement page finds the clone of each repository (by its remote), shows which branch is checked out and checks the feature branch out for you. Claude Code itself runs in your own terminal."
      >
        <Field
          label="Folder"
          hint="Absolute path (or ~/…) of the folder that contains the clones – subfolders are searched up to three levels deep. SpecHub in Docker only sees folders that are mounted, at the same path (SPECHUB_REPOS_DIR in .env)."
        >
          <Input value={form.localReposDir} onChange={(e) => set("localReposDir", e.target.value)} placeholder={workspace === "dev" ? "~/dev/work" : "~/dev/sidehustle"} autoComplete="off" />
        </Field>
        <TestRow label="Scan folder" state={localTest} onTest={testLocal} />
      </Section>

      {/* Agent sandbox */}
      <Section
        icon={Hammer}
        title="Agent sandbox"
        description="The review agent runs Claude Code read-only on a copy of the pull / merge request. Optionally its shell commands run in Claude Code's OS sandbox."
      >
        <SwitchRow
          label="OS sandbox for shell commands"
          hint="Runs the agent's Bash commands in Claude Code's sandbox (Seatbelt on macOS, bubblewrap on Linux): writes limited to the workspace, network limited to the domains below. Some environments (Docker without extra privileges) do not support it."
          checked={form.implSandbox}
          onChange={(v) => set("implSandbox", v)}
        />
        {form.implSandbox && (
          <Field label="Additional allowed domains" hint={`One per line. Always allowed: ${s.implDefaultDomains.join(", ")} and the configured GitLab host.`}>
            <Textarea rows={3} value={form.implAllowedDomains} onChange={(e) => set("implAllowedDomains", e.target.value)} placeholder={"nexus.example.com\n*.internal.example.com"} className="font-mono text-xs" />
          </Field>
        )}
      </Section>

      {/* Code review */}
      <Section
        icon={GitPullRequest}
        title="Code review"
        description="Review agent for pull/merge requests (Reviews page). Always Claude Code with the Claude credentials above, strictly read-only: it reads a local copy of the change, never executes it, and follows a review skill. Comments are drafts until you publish them."
      >
        <div className="grid gap-4 md:grid-cols-2">
          {!isClaude && claudeCredentials}
          <Field label="Model" hint={`Claude model of review runs. Empty = ${REVIEW_DEFAULT_MODEL}.`}>
            <Input value={form.reviewModel} onChange={(e) => set("reviewModel", e.target.value)} list="spechub-review-models" placeholder={REVIEW_DEFAULT_MODEL} />
            <datalist id="spechub-review-models">
              {(claudeModelsQ.data?.models ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </datalist>
          </Field>
          <ThinkingField value={form.reviewThinkingLevel} onChange={(v) => set("reviewThinkingLevel", v)} hint="Mapped to Claude's effort (off/minimal → low). Default high." />
          <Field label="Default skill" hint={`Preselected when assigning the agent. Empty = ${REVIEW_DEFAULT_SKILL} (bundled).`}>
            <Input value={form.reviewSkill} onChange={(e) => set("reviewSkill", e.target.value)} list="spechub-review-skills" placeholder={REVIEW_DEFAULT_SKILL} />
            <datalist id="spechub-review-skills">
              {(skillsQ.data?.skills ?? []).map((sk) => (
                <option key={sk.name} value={sk.name}>
                  {sk.source}
                </option>
              ))}
            </datalist>
          </Field>
          <Field label="Skill directories" hint="One per line; each holds <skill>/SKILL.md folders (Claude Code skill format). Always searched: ~/.claude/skills and SpecHub's skills/.">
            <Textarea rows={3} value={form.reviewSkillDirs} onChange={(e) => set("reviewSkillDirs", e.target.value)} placeholder={"~/team-skills\n/opt/review-skills"} className="font-mono text-xs" />
          </Field>
        </div>
        {!!skillsQ.data?.skills.length && (
          <div className="text-xs text-muted-foreground">
            Available skills:{" "}
            {skillsQ.data.skills.map((sk, i) => (
              <span key={sk.name} title={sk.description}>
                {i > 0 && ", "}
                <span className="font-mono text-foreground">{sk.name}</span> ({sk.source})
              </span>
            ))}
          </div>
        )}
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

function SwitchRow({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <Switch checked={checked} onCheckedChange={onChange} className="mt-0.5" />
      <span>
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-[11px] text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}

function ThinkingField({ value, onChange, hint }: { value: string; onChange: (v: string) => void; hint: string }) {
  return (
    <Field label="Thinking level" hint={hint}>
      <Select value={value} onValueChange={onChange}>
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
