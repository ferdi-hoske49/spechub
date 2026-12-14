import { json, readJson } from "@/lib/api/handler";
import { mergeRequestAction } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Body: { provider, repository, number, action: "approve" | "merge" | "reviewed", headSha? } – for pull/merge requests of others. */
export const POST = json(async (req: Request) => mergeRequestAction(await readJson(req)));
