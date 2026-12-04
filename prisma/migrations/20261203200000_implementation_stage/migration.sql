-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN "costUsd" REAL;

-- AlterTable
ALTER TABLE "ProjectRepository" ADD COLUMN "checkCommands" TEXT;
ALTER TABLE "ProjectRepository" ADD COLUMN "setupCommand" TEXT;

-- CreateTable
CREATE TABLE "ChangeRepo" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "specChangeId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'github',
    "fullName" TEXT NOT NULL,
    "baseBranch" TEXT NOT NULL,
    "baseCommitSha" TEXT,
    "validationJson" TEXT,
    "valid" BOOLEAN,
    "branch" TEXT,
    "branchUrl" TEXT,
    "publishedCommitSha" TEXT,
    "publishedAt" DATETIME,
    "remoteHeadSha" TEXT,
    "pushedAt" DATETIME,
    "checksJson" TEXT,
    "baselineJson" TEXT,
    "tasksJson" TEXT,
    "diffJson" TEXT,
    "mrUrl" TEXT,
    "mrNumber" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ChangeRepo_specChangeId_fkey" FOREIGN KEY ("specChangeId") REFERENCES "SpecChange" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Settings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "jiraBaseUrl" TEXT,
    "jiraAuthType" TEXT NOT NULL DEFAULT 'cloud',
    "jiraEmail" TEXT,
    "jiraTokenEnc" TEXT,
    "jiraAcceptanceField" TEXT,
    "githubApiUrl" TEXT,
    "githubTokenEnc" TEXT,
    "gitlabBaseUrl" TEXT,
    "gitlabTokenEnc" TEXT,
    "llmProvider" TEXT,
    "llmModel" TEXT,
    "llmApiKeyEnc" TEXT,
    "llmBaseUrl" TEXT,
    "llmThinkingLevel" TEXT NOT NULL DEFAULT 'medium',
    "llmAwsRegion" TEXT,
    "llmAwsProfile" TEXT,
    "agentEngine" TEXT,
    "claudeAuthType" TEXT NOT NULL DEFAULT 'api-key',
    "claudeTokenEnc" TEXT,
    "claudeModel" TEXT,
    "claudeBaseUrl" TEXT,
    "implModel" TEXT,
    "implMaxTurns" INTEGER,
    "implMaxBudgetUsd" REAL,
    "implSandbox" BOOLEAN NOT NULL DEFAULT false,
    "implAllowedDomains" TEXT,
    "implReview" BOOLEAN NOT NULL DEFAULT true,
    "implAutoPush" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Settings" ("agentEngine", "claudeAuthType", "claudeBaseUrl", "claudeModel", "claudeTokenEnc", "githubApiUrl", "githubTokenEnc", "gitlabBaseUrl", "gitlabTokenEnc", "id", "jiraAcceptanceField", "jiraAuthType", "jiraBaseUrl", "jiraEmail", "jiraTokenEnc", "llmApiKeyEnc", "llmAwsProfile", "llmAwsRegion", "llmBaseUrl", "llmModel", "llmProvider", "llmThinkingLevel", "updatedAt") SELECT "agentEngine", "claudeAuthType", "claudeBaseUrl", "claudeModel", "claudeTokenEnc", "githubApiUrl", "githubTokenEnc", "gitlabBaseUrl", "gitlabTokenEnc", "id", "jiraAcceptanceField", "jiraAuthType", "jiraBaseUrl", "jiraEmail", "jiraTokenEnc", "llmApiKeyEnc", "llmAwsProfile", "llmAwsRegion", "llmBaseUrl", "llmModel", "llmProvider", "llmThinkingLevel", "updatedAt" FROM "Settings";
DROP TABLE "Settings";
ALTER TABLE "new_Settings" RENAME TO "Settings";
CREATE TABLE "new_SpecArtifact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "specChangeId" TEXT NOT NULL,
    "repoKey" TEXT NOT NULL DEFAULT '',
    "filePath" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "previousContent" TEXT,
    "lastRunId" TEXT,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SpecArtifact_specChangeId_fkey" FOREIGN KEY ("specChangeId") REFERENCES "SpecChange" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SpecArtifact" ("content", "deleted", "filePath", "id", "lastRunId", "previousContent", "specChangeId", "updatedAt") SELECT "content", "deleted", "filePath", "id", "lastRunId", "previousContent", "specChangeId", "updatedAt" FROM "SpecArtifact";
DROP TABLE "SpecArtifact";
ALTER TABLE "new_SpecArtifact" RENAME TO "SpecArtifact";
CREATE UNIQUE INDEX "SpecArtifact_specChangeId_repoKey_filePath_key" ON "SpecArtifact"("specChangeId", "repoKey", "filePath");
CREATE TABLE "new_SpecChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "jiraIssueId" TEXT NOT NULL,
    "issueKey" TEXT NOT NULL,
    "changeId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'GENERATING',
    "repoProvider" TEXT NOT NULL DEFAULT 'github',
    "repository" TEXT NOT NULL,
    "repoScope" TEXT NOT NULL DEFAULT 'single',
    "baseBranch" TEXT NOT NULL,
    "baseCommitSha" TEXT,
    "branch" TEXT,
    "branchUrl" TEXT,
    "publishedCommitSha" TEXT,
    "publishedAt" DATETIME,
    "error" TEXT,
    "validationJson" TEXT,
    "valid" BOOLEAN,
    "lastRunId" TEXT,
    "implStatus" TEXT,
    "implError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SpecChange_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SpecChange" ("baseBranch", "baseCommitSha", "branch", "branchUrl", "changeId", "createdAt", "error", "id", "issueKey", "jiraIssueId", "lastRunId", "projectId", "publishedAt", "publishedCommitSha", "repoProvider", "repository", "status", "updatedAt", "valid", "validationJson") SELECT "baseBranch", "baseCommitSha", "branch", "branchUrl", "changeId", "createdAt", "error", "id", "issueKey", "jiraIssueId", "lastRunId", "projectId", "publishedAt", "publishedCommitSha", "repoProvider", "repository", "status", "updatedAt", "valid", "validationJson" FROM "SpecChange";
DROP TABLE "SpecChange";
ALTER TABLE "new_SpecChange" RENAME TO "SpecChange";
CREATE INDEX "SpecChange_repository_issueKey_idx" ON "SpecChange"("repository", "issueKey");
CREATE UNIQUE INDEX "SpecChange_projectId_issueKey_key" ON "SpecChange"("projectId", "issueKey");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "ChangeRepo_specChangeId_provider_fullName_key" ON "ChangeRepo"("specChangeId", "provider", "fullName");

-- Data: existing artifacts belong to the change's (single) target repository.
UPDATE "SpecArtifact" SET "repoKey" = (
  SELECT c."repoProvider" || ':' || c."repository" FROM "SpecChange" c WHERE c."id" = "SpecArtifact"."specChangeId"
) WHERE "repoKey" = '';

-- Data: one ChangeRepo row per existing change (its target repository).
INSERT INTO "ChangeRepo" ("id", "specChangeId", "provider", "fullName", "baseBranch", "baseCommitSha", "validationJson", "valid", "branch", "branchUrl", "publishedCommitSha", "publishedAt", "createdAt", "updatedAt")
SELECT 'c' || lower(hex(randomblob(12))), c."id", c."repoProvider", c."repository", c."baseBranch", c."baseCommitSha", c."validationJson", c."valid", c."branch", c."branchUrl", c."publishedCommitSha", c."publishedAt", c."createdAt", c."updatedAt"
FROM "SpecChange" c;
