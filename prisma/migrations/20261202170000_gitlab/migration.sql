-- AlterTable
ALTER TABLE "Settings" ADD COLUMN "gitlabBaseUrl" TEXT;
ALTER TABLE "Settings" ADD COLUMN "gitlabTokenEnc" TEXT;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ProjectRepository" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'github',
    "fullName" TEXT NOT NULL,
    "baseBranch" TEXT NOT NULL DEFAULT 'main',
    "position" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ProjectRepository_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ProjectRepository" ("baseBranch", "fullName", "id", "position", "projectId") SELECT "baseBranch", "fullName", "id", "position", "projectId" FROM "ProjectRepository";
DROP TABLE "ProjectRepository";
ALTER TABLE "new_ProjectRepository" RENAME TO "ProjectRepository";
CREATE UNIQUE INDEX "ProjectRepository_projectId_provider_fullName_key" ON "ProjectRepository"("projectId", "provider", "fullName");
CREATE TABLE "new_SpecChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "jiraIssueId" TEXT NOT NULL,
    "issueKey" TEXT NOT NULL,
    "changeId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'GENERATING',
    "repoProvider" TEXT NOT NULL DEFAULT 'github',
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
INSERT INTO "new_SpecChange" ("baseBranch", "baseCommitSha", "branch", "branchUrl", "changeId", "createdAt", "error", "id", "issueKey", "jiraIssueId", "lastRunId", "projectId", "publishedAt", "publishedCommitSha", "repository", "status", "updatedAt", "valid", "validationJson") SELECT "baseBranch", "baseCommitSha", "branch", "branchUrl", "changeId", "createdAt", "error", "id", "issueKey", "jiraIssueId", "lastRunId", "projectId", "publishedAt", "publishedCommitSha", "repository", "status", "updatedAt", "valid", "validationJson" FROM "SpecChange";
DROP TABLE "SpecChange";
ALTER TABLE "new_SpecChange" RENAME TO "SpecChange";
CREATE INDEX "SpecChange_repository_issueKey_idx" ON "SpecChange"("repository", "issueKey");
CREATE UNIQUE INDEX "SpecChange_projectId_issueKey_key" ON "SpecChange"("projectId", "issueKey");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

