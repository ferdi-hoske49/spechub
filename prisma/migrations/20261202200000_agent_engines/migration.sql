-- AlterTable
ALTER TABLE "Settings" ADD COLUMN "agentEngine" TEXT;
ALTER TABLE "Settings" ADD COLUMN "claudeAuthType" TEXT NOT NULL DEFAULT 'api-key';
ALTER TABLE "Settings" ADD COLUMN "claudeTokenEnc" TEXT;
ALTER TABLE "Settings" ADD COLUMN "claudeModel" TEXT;
ALTER TABLE "Settings" ADD COLUMN "claudeBaseUrl" TEXT;
