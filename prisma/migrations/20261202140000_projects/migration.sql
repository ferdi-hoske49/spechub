-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "jiraBoardId" INTEGER,
    "jiraBoardName" TEXT,
    "onlyMyTickets" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ProjectRepository" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "baseBranch" TEXT NOT NULL DEFAULT 'main',
    "position" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ProjectRepository_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "ProjectRepository_projectId_fullName_key" ON "ProjectRepository"("projectId", "fullName");

-- Data migration: the former single board/repository configuration becomes the first project.
INSERT INTO "Project" ("id", "name", "jiraBoardId", "jiraBoardName", "onlyMyTickets", "createdAt", "updatedAt")
SELECT 'default', COALESCE(NULLIF("jiraBoardName", ''), NULLIF("githubRepository", ''), 'Default project'), "jiraBoardId", "jiraBoardName", true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Settings" WHERE "id" = 1 AND ("jiraBoardId" IS NOT NULL OR COALESCE("githubRepository", '') <> '');

INSERT INTO "Project" ("id", "name", "onlyMyTickets", "createdAt", "updatedAt")
SELECT 'default', 'Default project', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "SpecChange") AND NOT EXISTS (SELECT 1 FROM "Project" WHERE "id" = 'default');

INSERT INTO "ProjectRepository" ("id", "projectId", "fullName", "baseBranch", "position")
SELECT 'default-repo', 'default', "githubRepository", COALESCE(NULLIF("githubBaseBranch", ''), 'main'), 0
FROM "Settings" WHERE "id" = 1 AND COALESCE("githubRepository", '') <> '' AND EXISTS (SELECT 1 FROM "Project" WHERE "id" = 'default');

-- Repositories referenced by existing spec changes but no longer configured.
INSERT OR IGNORE INTO "ProjectRepository" ("id", "projectId", "fullName", "baseBranch", "position")
SELECT lower(hex(randomblob(12))), 'default', "repository", MIN("baseBranch"), 1 FROM "SpecChange" GROUP BY "repository";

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
    "llmProvider" TEXT,
    "llmModel" TEXT,
    "llmApiKeyEnc" TEXT,
    "llmBaseUrl" TEXT,
    "llmThinkingLevel" TEXT NOT NULL DEFAULT 'medium',
    "llmAwsRegion" TEXT,
    "llmAwsProfile" TEXT,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Settings" ("githubApiUrl", "githubTokenEnc", "id", "jiraAcceptanceField", "jiraAuthType", "jiraBaseUrl", "jiraEmail", "jiraTokenEnc", "llmApiKeyEnc", "llmAwsProfile", "llmAwsRegion", "llmBaseUrl", "llmModel", "llmProvider", "llmThinkingLevel", "updatedAt") SELECT "githubApiUrl", "githubTokenEnc", "id", "jiraAcceptanceField", "jiraAuthType", "jiraBaseUrl", "jiraEmail", "jiraTokenEnc", "llmApiKeyEnc", "llmAwsProfile", "llmAwsRegion", "llmBaseUrl", "llmModel", "llmProvider", "llmThinkingLevel", "updatedAt" FROM "Settings";
DROP TABLE "Settings";
ALTER TABLE "new_Settings" RENAME TO "Settings";
CREATE TABLE "new_SpecChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SpecChange_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SpecChange" ("projectId", "baseBranch", "baseCommitSha", "branch", "branchUrl", "changeId", "createdAt", "error", "id", "issueKey", "jiraIssueId", "lastRunId", "publishedAt", "publishedCommitSha", "repository", "status", "updatedAt", "valid", "validationJson") SELECT 'default', "baseBranch", "baseCommitSha", "branch", "branchUrl", "changeId", "createdAt", "error", "id", "issueKey", "jiraIssueId", "lastRunId", "publishedAt", "publishedCommitSha", "repository", "status", "updatedAt", "valid", "validationJson" FROM "SpecChange";
DROP TABLE "SpecChange";
ALTER TABLE "new_SpecChange" RENAME TO "SpecChange";
CREATE INDEX "SpecChange_repository_issueKey_idx" ON "SpecChange"("repository", "issueKey");
CREATE UNIQUE INDEX "SpecChange_projectId_issueKey_key" ON "SpecChange"("projectId", "issueKey");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;


