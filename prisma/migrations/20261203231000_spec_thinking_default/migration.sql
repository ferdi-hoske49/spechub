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
    "llmThinkingLevel" TEXT NOT NULL DEFAULT 'high',
    "llmAwsRegion" TEXT,
    "llmAwsProfile" TEXT,
    "agentEngine" TEXT,
    "claudeAuthType" TEXT NOT NULL DEFAULT 'api-key',
    "claudeTokenEnc" TEXT,
    "claudeModel" TEXT,
    "claudeBaseUrl" TEXT,
    "implModel" TEXT,
    "implThinkingLevel" TEXT,
    "implMaxTurns" INTEGER,
    "implMaxBudgetUsd" REAL,
    "implSandbox" BOOLEAN NOT NULL DEFAULT false,
    "implAllowedDomains" TEXT,
    "implReview" BOOLEAN NOT NULL DEFAULT true,
    "implAutoPush" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Settings" ("agentEngine", "claudeAuthType", "claudeBaseUrl", "claudeModel", "claudeTokenEnc", "githubApiUrl", "githubTokenEnc", "gitlabBaseUrl", "gitlabTokenEnc", "id", "implAllowedDomains", "implAutoPush", "implMaxBudgetUsd", "implMaxTurns", "implModel", "implReview", "implSandbox", "implThinkingLevel", "jiraAcceptanceField", "jiraAuthType", "jiraBaseUrl", "jiraEmail", "jiraTokenEnc", "llmApiKeyEnc", "llmAwsProfile", "llmAwsRegion", "llmBaseUrl", "llmModel", "llmProvider", "llmThinkingLevel", "updatedAt") SELECT "agentEngine", "claudeAuthType", "claudeBaseUrl", "claudeModel", "claudeTokenEnc", "githubApiUrl", "githubTokenEnc", "gitlabBaseUrl", "gitlabTokenEnc", "id", "implAllowedDomains", "implAutoPush", "implMaxBudgetUsd", "implMaxTurns", "implModel", "implReview", "implSandbox", "implThinkingLevel", "jiraAcceptanceField", "jiraAuthType", "jiraBaseUrl", "jiraEmail", "jiraTokenEnc", "llmApiKeyEnc", "llmAwsProfile", "llmAwsRegion", "llmBaseUrl", "llmModel", "llmProvider", "llmThinkingLevel", "updatedAt" FROM "Settings";
DROP TABLE "Settings";
ALTER TABLE "new_Settings" RENAME TO "Settings";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

