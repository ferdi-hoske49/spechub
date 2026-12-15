-- Ticket source per project: a Jira board (default, as before) or a GitHub Project (v2) with its issues.
ALTER TABLE "Project" ADD COLUMN "tracker" TEXT NOT NULL DEFAULT 'jira';
ALTER TABLE "Project" ADD COLUMN "githubProjectId" TEXT;
ALTER TABLE "Project" ADD COLUMN "githubProjectTitle" TEXT;
ALTER TABLE "Project" ADD COLUMN "githubProjectUrl" TEXT;
