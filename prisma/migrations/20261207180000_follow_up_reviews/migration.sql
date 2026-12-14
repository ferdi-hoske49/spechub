-- Follow-up reviews: build on an earlier review of the same pull/merge request
ALTER TABLE "CodeReview" ADD COLUMN "previousReviewId" TEXT;
ALTER TABLE "CodeReview" ADD COLUMN "previousHeadSha" TEXT;
ALTER TABLE "CodeReview" ADD COLUMN "previousRating" INTEGER;
ALTER TABLE "CodeReview" ADD COLUMN "priorJson" TEXT;
