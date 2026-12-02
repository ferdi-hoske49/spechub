import "server-only";
import { db } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { ConfigError } from "@/lib/errors";
import type { Settings } from "@/generated/prisma/client";

export type JiraAuthType = "cloud" | "datacenter" | "crowd";

export interface JiraConfig {
  baseUrl: string;
  authType: JiraAuthType;
  email: string | null;
  token: string;
  boardId: number | null;
  acceptanceField: string | null;
}

export interface GithubConfig {
  apiUrl: string;
  token: string;
  repository: string | null; // owner/repo
  baseBranch: string;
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

/** Shape returned to the browser – never contains secrets. */
export interface PublicSettings {
  jiraBaseUrl: string;
  jiraAuthType: JiraAuthType;
  jiraEmail: string;
  hasJiraToken: boolean;
  jiraBoardId: number | null;
  jiraBoardName: string;
  jiraAcceptanceField: string;
  githubApiUrl: string;
  hasGithubToken: boolean;
  githubRepository: string;
  githubBaseBranch: string;
  llmProvider: string;
  llmModel: string;
  hasLlmApiKey: boolean;
  llmBaseUrl: string;
  llmThinkingLevel: string;
  llmAwsRegion: string;
  llmAwsProfile: string;
  /** LLM defaults coming from server environment (if any). */
  serverLlm: { provider: string | null; model: string | null; hasApiKey: boolean; awsRegion: string | null; hasAwsCredentials: boolean };
}

export interface SettingsInput {
  jiraBaseUrl?: string;
  jiraAuthType?: JiraAuthType;
  jiraEmail?: string;
  /** undefined = keep, "" or null = clear, other = set */
  jiraToken?: string | null;
  jiraBoardId?: number | null;
  jiraBoardName?: string | null;
  jiraAcceptanceField?: string | null;
  githubApiUrl?: string | null;
  githubToken?: string | null;
  githubRepository?: string | null;
  githubBaseBranch?: string;
  llmProvider?: string | null;
  llmModel?: string | null;
  llmApiKey?: string | null;
  llmBaseUrl?: string | null;
  llmThinkingLevel?: string;
  llmAwsRegion?: string | null;
  llmAwsProfile?: string | null;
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
    jiraBoardId: input.jiraBoardId,
    jiraBoardName: trimOrNull(input.jiraBoardName ?? undefined),
    jiraAcceptanceField: trimOrNull(input.jiraAcceptanceField ?? undefined),
    githubApiUrl: trimOrNull(input.githubApiUrl ?? undefined)?.replace(/\/+$/, ""),
    githubTokenEnc: secretUpdate(input.githubToken),
    githubRepository: trimOrNull(input.githubRepository ?? undefined),
    githubBaseBranch: input.githubBaseBranch?.trim() || undefined,
    llmProvider: trimOrNull(input.llmProvider ?? undefined),
    llmModel: trimOrNull(input.llmModel ?? undefined),
    llmApiKeyEnc: secretUpdate(input.llmApiKey),
    llmBaseUrl: trimOrNull(input.llmBaseUrl ?? undefined),
    llmThinkingLevel: input.llmThinkingLevel,
    llmAwsRegion: trimOrNull(input.llmAwsRegion ?? undefined),
    llmAwsProfile: trimOrNull(input.llmAwsProfile ?? undefined),
  };
  // input.jiraBoardId === null explicitly clears; the trimOrNull helpers map "" to null.
  if (input.jiraBoardName === null) data.jiraBoardName = null;
  if (input.jiraAcceptanceField === null) data.jiraAcceptanceField = null;
  if (input.githubApiUrl === null) data.githubApiUrl = null;
  if (input.githubRepository === null) data.githubRepository = null;
  if (input.llmProvider === null) data.llmProvider = null;
  if (input.llmModel === null) data.llmModel = null;
  if (input.llmBaseUrl === null) data.llmBaseUrl = null;
  if (input.llmAwsRegion === null) data.llmAwsRegion = null;
  if (input.llmAwsProfile === null) data.llmAwsProfile = null;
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
    jiraBoardId: s.jiraBoardId,
    jiraBoardName: s.jiraBoardName ?? "",
    jiraAcceptanceField: s.jiraAcceptanceField ?? "",
    githubApiUrl: s.githubApiUrl ?? "",
    hasGithubToken: !!s.githubTokenEnc || !!process.env.SPECHUB_GITHUB_TOKEN,
    githubRepository: s.githubRepository ?? "",
    githubBaseBranch: s.githubBaseBranch || "main",
    llmProvider: s.llmProvider ?? "",
    llmModel: s.llmModel ?? "",
    hasLlmApiKey: !!s.llmApiKeyEnc,
    llmBaseUrl: s.llmBaseUrl ?? "",
    llmThinkingLevel: s.llmThinkingLevel || "medium",
    llmAwsRegion: s.llmAwsRegion ?? "",
    llmAwsProfile: s.llmAwsProfile ?? "",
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
    boardId: overrides?.boardId ?? s.jiraBoardId,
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
    repository: overrides?.repository ?? s.githubRepository,
    baseBranch: overrides?.baseBranch || s.githubBaseBranch || "main",
  };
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
    thinkingLevel: s.llmThinkingLevel || process.env.LLM_THINKING_LEVEL || "medium",
    awsRegion: s.llmAwsRegion || null,
    awsProfile: s.llmAwsProfile || null,
  };
}

export function requireRepository(cfg: GithubConfig): { owner: string; repo: string; full: string } {
  if (!cfg.repository) throw new ConfigError("GitHub repository is not configured.");
  const [owner, repo] = cfg.repository.split("/");
  if (!owner || !repo) throw new ConfigError(`Invalid repository "${cfg.repository}" – expected owner/repo.`);
  return { owner, repo, full: `${owner}/${repo}` };
}
