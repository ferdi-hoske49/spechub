-- Workspaces: every project belongs to one workspace ("dev" = work, "sihu" = private). Existing projects stay in "dev".
ALTER TABLE "Project" ADD COLUMN "workspace" TEXT NOT NULL DEFAULT 'dev';

CREATE INDEX "Project_workspace_idx" ON "Project"("workspace");
