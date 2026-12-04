import "server-only";
import { db } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { ConfigError } from "@/lib/errors";
import type { Settings } from "@/generated/prisma/client";
import { isAgentEngineId, type AgentEngineId } from "@/lib/agent/engines/types";

export type JiraAuthType = "cloud" | "datacenter" | "crowd";

export interface JiraConfig {
  baseUrl: string;
  authType: JiraAuthType;
  email: string | null;
  token: string;
  acceptanceField: string | null;
}

export interface GithubConfig {
  apiUrl: string;
  token: string;
}

export interface GitlabConfig {
  /** Instance URL, e.g. https://gitlab.com (the /api/v4 suffix is optional). */
  baseUrl: string;
  token: string;
}

export interface LlmConfig {
  provider: string;
  model: string;
  apiKey: string | null;
  baseUrl: string | null;
  thinkingLevel: string;
  awsRegion: string | null;
  awsProfile: string | null;
}

/** How the Claude Agent SDK authenticates. "environment" = whatever the server process has (env vars, local `claude login`). */
export type ClaudeAuthType = "api-key" | "oauth-token" | "environment";
const CLAUDE_AUTH_TYPES: ClaudeAuthType[] = ["api-key", "oauth-token", "environment"];
const isClaudeAuthType = (v: unknown): v is ClaudeAuthType => CLAUDE_AUTH_TYPES.includes(v as ClaudeAuthType);
const CLAUDE_DEFAULT_MODEL = "claude-opus-5-5";
/** Spec generation / refinement default: thorough reasoning. */
export const SPEC_DEFAULT_THINKING_LEVEL = "high";
/** Implementation defaults: a faster model with medium effort (the specs already did the thinking). */
export const IMPL_DEFAULT_MODEL = "claude-sonnet-5-5";
export const IMPL_DEFAULT_THINKING_LEVEL = "medium";

export interface ClaudeAgentConfig {
  authType: ClaudeAuthType;
  /** API key or OAuth token (null for "environment"). */
  token: string | null;
  model: string;
  baseUrl: string | null;
  thinkingLevel: string;
}

export interface ImplementationConfig {
  /** Model of implementation runs (default: IMPL_DEFAULT_MODEL). */
  model: string;
  /** Thinking level (mapped to Claude's effort) of implementation runs. */
  thinkingLevel: string;
  maxTurns: number;
  maxBudgetUsd: number | null;
  sandbox: boolean;
  /** Network domains the sandboxed shell may reach (defaults + configured). */
  allowedDomains: string[];
  review: boolean;
  autoPush: boolean;
}

export const IMPL_DEFAULT_MAX_TURNS = 400;

/** Package registries etc. reachable from the sandboxed shell by default. */
export const IMPL_DEFAULT_DOMAINS = [
  "registry.npmjs.org",
  "*.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "repo.maven.apache.org",
  "repo1.maven.org",
  "*.gradle.org",
  "plugins.gradle.org",
  "services.gradle.org",
  "proxy.golang.org",
  "sum.golang.org",
  "storage.googleapis.com",
  "crates.io",
  "static.crates.io",
  "index.crates.io",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
];

/** Shape returned to the browser – never contains secrets. */
export interface PublicSettings {
  jiraBaseUrl: string;
  jiraAuthType: JiraAuthType;
  jiraEmail: string;
  hasJiraToken: boolean;
  jiraAcceptanceField: string;
  githubApiUrl: string;
  hasGithubToken: boolean;
  gitlabBaseUrl: string;
  hasGitlabToken: boolean;
  llmProvider: string;
  llmModel: string;
  hasLlmApiKey: boolean;
  llmBaseUrl: string;
  llmThinkingLevel: string;
  llmAwsRegion: string;
  llmAwsProfile: string;
  agentEngine: AgentEngineId;
  claudeAuthType: ClaudeAuthType;
  hasClaudeToken: boolean;
  claudeModel: string;
  claudeBaseUrl: string;
  /** Claude credentials present in the server environment. */
  serverClaude: { hasApiKey: boolean; hasOauthToken: boolean };
  implModel: string;
  implThinkingLevel: string;
  implMaxTurns: number | null;
  implMaxBudgetUsd: number | null;
  implSandbox: boolean;
  implAllowedDomains: string;
  implReview: boolean;
  implAutoPush: boolean;
  implDefaultDomains: string[];
  /** LLM defaults coming from server environment (if any). */
  serverLlm: { provider: string | null; model: string | null; hasApiKey: boolean; awsRegion: string | null; hasAwsCredentials: boolean };
}

export interface SettingsInput {
  jiraBaseUrl?: string;
  jiraAuthType?: JiraAuthType;
  jiraEmail?: string;
  /** undefined = keep, "" or null = clear, other = set */
  jiraToken?: string | null;
  jiraAcceptanceField?: string | null;
  githubApiUrl?: string | null;
  githubToken?: string | null;
  gitlabBaseUrl?: string | null;
  gitlabToken?: string | null;
  llmProvider?: string | null;
  llmModel?: string | null;
  llmApiKey?: string | null;
  llmBaseUrl?: string | null;
  llmThinkingLevel?: string;
  llmAwsRegion?: string | null;
  llmAwsProfile?: string | null;
  agentEngine?: string | null;
  claudeAuthType?: string;
  claudeToken?: string | null;
  claudeModel?: string | null;
  claudeBaseUrl?: string | null;
  implModel?: string | null;
  implThinkingLevel?: string;
  implMaxTurns?: number | string | null;
  implMaxBudgetUsd?: number | string | null;
  implSandbox?: boolean;
  implAllowedDomains?: string | null;
  implReview?: boolean;
  implAutoPush?: boolean;
}

/** undefined = keep, null / "" / invalid = clear */
function numberUpdate(v: number | string | null | undefined, opts: { int?: boolean; min?: number }): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < (opts.min ?? 0)) return null;
  return opts.int ? Math.round(n) : n;
}

export async function getSettingsRow(): Promise<Settings> {
  const row = await db.settings.findUnique({ where: { id: 1 } });
  if (row) return row;
  return db.settings.create({ data: { id: 1 } });
}

const trimOrNull = (v: string | null | undefined) => {
  if (v === undefined) return undefined;
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

function secretUpdate(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  const t = (v ?? "").trim();
  return t === "" ? null : encrypt(t);
}

export async function updateSettings(input: SettingsInput): Promise<PublicSettings> {
  await getSettingsRow();
  const data: Record<string, unknown> = {
    jiraBaseUrl: trimOrNull(input.jiraBaseUrl)?.replace(/\/+$/, ""),
    jiraAuthType: input.jiraAuthType,
    jiraEmail: trimOrNull(input.jiraEmail),
    jiraTokenEnc: secretUpdate(input.jiraToken),
    jiraAcceptanceField: trimOrNull(input.jiraAcceptanceField ?? undefined),
    githubApiUrl: trimOrNull(input.githubApiUrl ?? undefined)?.replace(/\/+$/, ""),
    githubTokenEnc: secretUpdate(input.githubToken),
    gitlabBaseUrl: trimOrNull(input.gitlabBaseUrl ?? undefined)?.replace(/\/+$/, "").replace(/\/api\/v4$/, ""),
    gitlabTokenEnc: secretUpdate(input.gitlabToken),
    llmProvider: trimOrNull(input.llmProvider ?? undefined),
    llmModel: trimOrNull(input.llmModel ?? undefined),
    llmApiKeyEnc: secretUpdate(input.llmApiKey),
    llmBaseUrl: trimOrNull(input.llmBaseUrl ?? undefined),
    llmThinkingLevel: input.llmThinkingLevel,
    llmAwsRegion: trimOrNull(input.llmAwsRegion ?? undefined),
    llmAwsProfile: trimOrNull(input.llmAwsProfile ?? undefined),
    agentEngine: input.agentEngine === undefined ? undefined : isAgentEngineId(input.agentEngine) ? input.agentEngine : null,
    claudeAuthType: isClaudeAuthType(input.claudeAuthType) ? input.claudeAuthType : undefined,
    claudeTokenEnc: secretUpdate(input.claudeToken),
    claudeModel: trimOrNull(input.claudeModel ?? undefined),
    claudeBaseUrl: trimOrNull(input.claudeBaseUrl ?? undefined)?.replace(/\/+$/, ""),
    implModel: trimOrNull(input.implModel ?? undefined),
    implThinkingLevel: input.implThinkingLevel,
    implMaxTurns: numberUpdate(input.implMaxTurns, { int: true, min: 1 }),
    implMaxBudgetUsd: numberUpdate(input.implMaxBudgetUsd, { min: 0.01 }),
    implSandbox: typeof input.implSandbox === "boolean" ? input.implSandbox : undefined,
    implAllowedDomains: trimOrNull(input.implAllowedDomains ?? undefined),
    implReview: typeof input.implReview === "boolean" ? input.implReview : undefined,
    implAutoPush: typeof input.implAutoPush === "boolean" ? input.implAutoPush : undefined,
  };
  // The trimOrNull helpers map "" to null; explicit null clears as well.
  if (input.jiraAcceptanceField === null) data.jiraAcceptanceField = null;
  if (input.githubApiUrl === null) data.githubApiUrl = null;
  if (input.gitlabBaseUrl === null) data.gitlabBaseUrl = null;
  if (input.llmProvider === null) data.llmProvider = null;
  if (input.llmModel === null) data.llmModel = null;
  if (input.llmBaseUrl === null) data.llmBaseUrl = null;
  if (input.llmAwsRegion === null) data.llmAwsRegion = null;
  if (input.llmAwsProfile === null) data.llmAwsProfile = null;
  if (input.claudeModel === null) data.claudeModel = null;
  if (input.claudeBaseUrl === null) data.claudeBaseUrl = null;
  if (input.implModel === null) data.implModel = null;
  if (input.implAllowedDomains === null) data.implAllowedDomains = null;
  for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
  await db.settings.update({ where: { id: 1 }, data });
  return getPublicSettings();
}

export async function getPublicSettings(): Promise<PublicSettings> {
  const s = await getSettingsRow();
  return {
    jiraBaseUrl: s.jiraBaseUrl ?? "",
    jiraAuthType: (s.jiraAuthType as JiraAuthType) ?? "cloud",
    jiraEmail: s.jiraEmail ?? "",
    hasJiraToken: !!s.jiraTokenEnc,
    jiraAcceptanceField: s.jiraAcceptanceField ?? "",
    githubApiUrl: s.githubApiUrl ?? "",
    hasGithubToken: !!s.githubTokenEnc || !!process.env.SPECHUB_GITHUB_TOKEN,
    gitlabBaseUrl: s.gitlabBaseUrl ?? "",
    hasGitlabToken: !!s.gitlabTokenEnc || !!process.env.SPECHUB_GITLAB_TOKEN,
    llmProvider: s.llmProvider ?? "",
    llmModel: s.llmModel ?? "",
    hasLlmApiKey: !!s.llmApiKeyEnc,
    llmBaseUrl: s.llmBaseUrl ?? "",
    llmThinkingLevel: s.llmThinkingLevel || SPEC_DEFAULT_THINKING_LEVEL,
    llmAwsRegion: s.llmAwsRegion ?? "",
    llmAwsProfile: s.llmAwsProfile ?? "",
    agentEngine: engineIdOf(s),
    claudeAuthType: isClaudeAuthType(s.claudeAuthType) ? s.claudeAuthType : "api-key",
    hasClaudeToken: !!s.claudeTokenEnc,
    claudeModel: s.claudeModel ?? "",
    claudeBaseUrl: s.claudeBaseUrl ?? "",
    serverClaude: { hasApiKey: !!process.env.ANTHROPIC_API_KEY, hasOauthToken: !!process.env.CLAUDE_CODE_OAUTH_TOKEN },
    implModel: s.implModel ?? "",
    implThinkingLevel: s.implThinkingLevel || IMPL_DEFAULT_THINKING_LEVEL,
    implMaxTurns: s.implMaxTurns ?? null,
    implMaxBudgetUsd: s.implMaxBudgetUsd ?? null,
    implSandbox: s.implSandbox,
    implAllowedDomains: s.implAllowedDomains ?? "",
    implReview: s.implReview,
    implAutoPush: s.implAutoPush,
    implDefaultDomains: IMPL_DEFAULT_DOMAINS,
    serverLlm: {
      provider: process.env.LLM_PROVIDER ?? null,
      model: process.env.LLM_MODEL ?? null,
      hasApiKey: !!process.env.LLM_API_KEY,
      awsRegion: process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? null,
      hasAwsCredentials: !!(
        process.env.AWS_PROFILE ||
        (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) ||
        process.env.AWS_BEARER_TOKEN_BEDROCK ||
        process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI ||
        process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI ||
        process.env.AWS_WEB_IDENTITY_TOKEN_FILE
      ),
    },
  };
}

export async function getJiraConfig(overrides?: Partial<JiraConfig>): Promise<JiraConfig> {
  const s = await getSettingsRow();
  const baseUrl = (overrides?.baseUrl || s.jiraBaseUrl || "").replace(/\/+$/, "");
  const token = overrides?.token || decrypt(s.jiraTokenEnc);
  const authType = (overrides?.authType || s.jiraAuthType || "cloud") as JiraAuthType;
  const email = overrides?.email ?? s.jiraEmail;
  if (!baseUrl) throw new ConfigError("Jira base URL is not configured.");
  if (!token)
    throw new ConfigError(authType === "crowd" ? "Jira Crowd session cookie (crowd.token_key) is not configured." : "Jira API token is not configured.");
  if (authType === "cloud" && !email) throw new ConfigError("Jira e-mail / username is required for Jira Cloud authentication.");
  return {
    baseUrl,
    authType,
    email: email ?? null,
    token,
    acceptanceField: s.jiraAcceptanceField,
  };
}

export async function getGithubConfig(overrides?: Partial<GithubConfig>): Promise<GithubConfig> {
  const s = await getSettingsRow();
  const token = overrides?.token || decrypt(s.githubTokenEnc) || process.env.SPECHUB_GITHUB_TOKEN;
  if (!token) throw new ConfigError("GitHub token is not configured.");
  return {
    apiUrl: overrides?.apiUrl || s.githubApiUrl || "https://api.github.com",
    token,
  };
}

export async function getGitlabConfig(overrides?: Partial<GitlabConfig>): Promise<GitlabConfig> {
  const s = await getSettingsRow();
  const token = overrides?.token || decrypt(s.gitlabTokenEnc) || process.env.SPECHUB_GITLAB_TOKEN;
  const baseUrl = overrides?.baseUrl || s.gitlabBaseUrl || process.env.SPECHUB_GITLAB_URL || "https://gitlab.com";
  if (!token) throw new ConfigError("GitLab token is not configured.");
  return { baseUrl: baseUrl.replace(/\/+$/, ""), token };
}

export async function getLlmConfig(): Promise<LlmConfig> {
  const s = await getSettingsRow();
  const provider = s.llmProvider || process.env.LLM_PROVIDER;
  const model = s.llmModel || process.env.LLM_MODEL;
  if (!provider || !model) throw new ConfigError("LLM provider and model are not configured (Settings or LLM_PROVIDER / LLM_MODEL).");
  return {
    provider,
    model,
    apiKey: decrypt(s.llmApiKeyEnc) || process.env.LLM_API_KEY || null,
    baseUrl: s.llmBaseUrl || process.env.LLM_BASE_URL || null,
    thinkingLevel: s.llmThinkingLevel || process.env.LLM_THINKING_LEVEL || SPEC_DEFAULT_THINKING_LEVEL,
    awsRegion: s.llmAwsRegion || null,
    awsProfile: s.llmAwsProfile || null,
  };
}

function engineIdOf(s: Settings): AgentEngineId {
  if (isAgentEngineId(s.agentEngine)) return s.agentEngine;
  const env = process.env.SPECHUB_AGENT_ENGINE;
  return isAgentEngineId(env) ? env : "pi";
}

/** Selected agent engine: Settings → SPECHUB_AGENT_ENGINE → "pi". */
export async function getAgentEngineId(): Promise<AgentEngineId> {
  return engineIdOf(await getSettingsRow());
}

export async function getClaudeAgentConfig(): Promise<ClaudeAgentConfig> {
  const s = await getSettingsRow();
  const authType: ClaudeAuthType = isClaudeAuthType(s.claudeAuthType) ? s.claudeAuthType : "api-key";
  const envToken = authType === "api-key" ? process.env.ANTHROPIC_API_KEY : authType === "oauth-token" ? process.env.CLAUDE_CODE_OAUTH_TOKEN : undefined;
  const token = authType === "environment" ? null : decrypt(s.claudeTokenEnc) || envToken || null;
  if (authType === "api-key" && !token) throw new ConfigError("Claude Agent SDK: no Anthropic API key configured (Settings or ANTHROPIC_API_KEY).");
  if (authType === "oauth-token" && !token)
    throw new ConfigError("Claude Agent SDK: no OAuth token configured (Settings or CLAUDE_CODE_OAUTH_TOKEN – create one with `claude setup-token`).");
  return {
    authType,
    token,
    model: s.claudeModel || process.env.CLAUDE_AGENT_MODEL || CLAUDE_DEFAULT_MODEL,
    baseUrl: s.claudeBaseUrl || null,
    thinkingLevel: s.llmThinkingLevel || process.env.LLM_THINKING_LEVEL || SPEC_DEFAULT_THINKING_LEVEL,
  };
}

export async function getImplementationConfig(): Promise<ImplementationConfig> {
  const s = await getSettingsRow();
  const extra = (s.implAllowedDomains ?? "")
    .split(/[\s,]+/)
    .map((d) => d.trim())
    .filter(Boolean);
  const gitlabHost = (() => {
    try {
      return new URL(s.gitlabBaseUrl || process.env.SPECHUB_GITLAB_URL || "https://gitlab.com").hostname;
    } catch {
      return null;
    }
  })();
  return {
    model: s.implModel || process.env.SPECHUB_IMPL_MODEL || IMPL_DEFAULT_MODEL,
    thinkingLevel: s.implThinkingLevel || process.env.SPECHUB_IMPL_THINKING_LEVEL || IMPL_DEFAULT_THINKING_LEVEL,
    maxTurns: s.implMaxTurns || Number(process.env.SPECHUB_IMPL_MAX_TURNS) || IMPL_DEFAULT_MAX_TURNS,
    maxBudgetUsd: s.implMaxBudgetUsd ?? (Number(process.env.SPECHUB_IMPL_MAX_BUDGET_USD) || null),
    sandbox: s.implSandbox,
    allowedDomains: [...new Set([...IMPL_DEFAULT_DOMAINS, ...(gitlabHost ? [gitlabHost] : []), ...extra])],
    review: s.implReview,
    autoPush: s.implAutoPush,
  };
}
