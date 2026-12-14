import { json, readJson } from "@/lib/api/handler";
import { pushMergeRequestBranch } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Body: { provider, repository, number }. Pushes the local commits of the source branch (fast-forward only). */
export const POST = json(async (req: Request) => pushMergeRequestBranch(await readJson(req)));
