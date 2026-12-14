import { json, readJson } from "@/lib/api/handler";
import { checkoutMergeRequestBranch } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Body: { provider, repository, number }. Checks the source branch out in the local clone. */
export const POST = json(async (req: Request) => checkoutMergeRequestBranch(await readJson(req)));
