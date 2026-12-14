-- "Sent back to the author": I reviewed a pull/merge request of someone else (published comments / approved) at this head commit.
CREATE TABLE "MrHandback" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "repository" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "headSha" TEXT NOT NULL,
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "MrHandback_provider_repository_number_idx" ON "MrHandback"("provider", "repository", "number");
