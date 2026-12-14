-- AlterTable
ALTER TABLE "Settings" ADD COLUMN "reviewModel" TEXT;
ALTER TABLE "Settings" ADD COLUMN "reviewThinkingLevel" TEXT;
ALTER TABLE "Settings" ADD COLUMN "reviewSkill" TEXT;
ALTER TABLE "Settings" ADD COLUMN "reviewSkillDirs" TEXT;

-- CreateTable
CREATE TABLE "CodeReview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "repository" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "author" TEXT,
    "sourceBranch" TEXT NOT NULL,
    "targetBranch" TEXT NOT NULL,
    "headSha" TEXT NOT NULL,
    "baseSha" TEXT NOT NULL,
    "startSha" TEXT,
    "skill" TEXT NOT NULL,
    "model" TEXT,
    "autoPublish" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "summary" TEXT,
    "rating" INTEGER,
    "verdict" TEXT,
    "ratingReason" TEXT,
    "diffJson" TEXT,
    "error" TEXT,
    "costUsd" REAL,
    "summaryUrl" TEXT,
    "summaryPublishedAt" DATETIME,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME
);

-- CreateTable
CREATE TABLE "ReviewComment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reviewId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "oldPath" TEXT,
    "line" INTEGER NOT NULL,
    "startLine" INTEGER,
    "side" TEXT NOT NULL DEFAULT 'new',
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "suggestion" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "remoteUrl" TEXT,
    "publishError" TEXT,
    "publishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReviewComment_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "CodeReview" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "CodeReview_provider_repository_number_startedAt_idx" ON "CodeReview"("provider", "repository", "number", "startedAt");

-- CreateIndex
CREATE INDEX "ReviewComment_reviewId_idx" ON "ReviewComment"("reviewId");
