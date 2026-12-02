-- CreateTable
CREATE TABLE "Settings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "jiraBaseUrl" TEXT,
    "jiraAuthType" TEXT NOT NULL DEFAULT 'cloud',
    "jiraEmail" TEXT,
    "jiraTokenEnc" TEXT,
    "jiraBoardId" INTEGER,
    "jiraBoardName" TEXT,
    "jiraAcceptanceField" TEXT,
    "githubApiUrl" TEXT,
    "githubTokenEnc" TEXT,
    "githubRepository" TEXT,
    "githubBaseBranch" TEXT NOT NULL DEFAULT 'main',
    "llmProvider" TEXT,
    "llmModel" TEXT,
    "llmApiKeyEnc" TEXT,
    "llmBaseUrl" TEXT,
    "llmThinkingLevel" TEXT NOT NULL DEFAULT 'medium',
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SpecChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jiraIssueId" TEXT NOT NULL,
    "issueKey" TEXT NOT NULL,
    "changeId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'GENERATING',
    "repository" TEXT NOT NULL,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SpecArtifact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "specChangeId" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "previousContent" TEXT,
    "lastRunId" TEXT,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SpecArtifact_specChangeId_fkey" FOREIGN KEY ("specChangeId") REFERENCES "SpecChange" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AgentRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "specChangeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "instruction" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "summary" TEXT,
    "changesJson" TEXT,
    "error" TEXT,
    "model" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "AgentRun_specChangeId_fkey" FOREIGN KEY ("specChangeId") REFERENCES "SpecChange" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "SpecChange_repository_issueKey_key" ON "SpecChange"("repository", "issueKey");

-- CreateIndex
CREATE UNIQUE INDEX "SpecArtifact_specChangeId_filePath_key" ON "SpecArtifact"("specChangeId", "filePath");

-- CreateIndex
CREATE INDEX "AgentRun_specChangeId_startedAt_idx" ON "AgentRun"("specChangeId", "startedAt");
