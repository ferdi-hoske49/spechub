-- Manual stage of a ticket on the overview board + Jira "To Do" status names
ALTER TABLE "Settings" ADD COLUMN "jiraStatusTodo" TEXT;

CREATE TABLE "TicketOverride" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "issueKey" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "baseStage" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TicketOverride_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TicketOverride_projectId_issueKey_key" ON "TicketOverride"("projectId", "issueKey");
