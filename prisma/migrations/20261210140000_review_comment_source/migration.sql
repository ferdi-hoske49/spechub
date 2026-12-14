-- Who wrote a review comment: the review agent or the human reviewer (added by hand in the diff).
ALTER TABLE "ReviewComment" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'agent';
