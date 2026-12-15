import { json, readJson } from "@/lib/api/handler";
import { mergeBaseIntoMergeRequestBranch } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Body: { provider, repository, number }. Merges the current target branch into the local source branch (nothing is pushed). */
export const POST = json(async (req: Request) => mergeBaseIntoMergeRequestBranch(await readJson(req)));
