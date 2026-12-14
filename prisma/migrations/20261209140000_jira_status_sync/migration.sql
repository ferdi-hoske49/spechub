-- Jira status sync: tickets follow the pipeline (In Progress → Review → Done)
ALTER TABLE "Settings" ADD COLUMN "jiraSyncStatus" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Settings" ADD COLUMN "jiraStatusInProgress" TEXT;
ALTER TABLE "Settings" ADD COLUMN "jiraStatusReview" TEXT;
ALTER TABLE "Settings" ADD COLUMN "jiraStatusDone" TEXT;
ALTER TABLE "SpecChange" ADD COLUMN "jiraSynced" TEXT;
