-- Reviews sent before "sent back to the author" existed: every review with published comments or a published summary counts as sent at its head.
INSERT INTO "MrHandback" ("id", "provider", "repository", "number", "headSha", "approved", "createdAt")
SELECT 'backfill-' || r."id", r."provider", r."repository", r."number", r."headSha", 0,
       COALESCE((SELECT MAX(c."publishedAt") FROM "ReviewComment" c WHERE c."reviewId" = r."id" AND c."status" = 'PUBLISHED'), r."summaryPublishedAt", r."startedAt")
FROM "CodeReview" r
WHERE r."summaryPublishedAt" IS NOT NULL
   OR EXISTS (SELECT 1 FROM "ReviewComment" c WHERE c."reviewId" = r."id" AND c."status" = 'PUBLISHED');
