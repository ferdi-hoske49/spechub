import { json } from "@/lib/api/handler";
import { listReviewSkills } from "@/lib/review/service";

export const dynamic = "force-dynamic";

export const GET = json(async () => listReviewSkills());
