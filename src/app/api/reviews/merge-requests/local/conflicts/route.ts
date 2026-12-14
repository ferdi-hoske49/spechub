import { json, readJson } from "@/lib/api/handler";
import { checkMergeRequestConflicts } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Body: { provider, repository, number }. Merge conflict check of the local source branch against the target branch. */
export const POST = json(async (req: Request) => checkMergeRequestConflicts(await readJson(req)));
