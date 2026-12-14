import { json, readJson } from "@/lib/api/handler";
import { startReview } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Assigns the review agent to a PR/MR. Body: { provider, repository, number, skill?, autoPublish?, followUp?, previousReviewId? } → { reviewId } */
export const POST = json(async (req: Request) => startReview(await readJson(req)));
