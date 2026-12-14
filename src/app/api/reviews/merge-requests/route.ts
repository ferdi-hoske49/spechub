import { json } from "@/lib/api/handler";
import { listMyMergeRequests } from "@/lib/review/service";

export const dynamic = "force-dynamic";

/** Open PRs/MRs of the configured GitHub/GitLab accounts: created by me + review requested from me. */
/** Lists are cached briefly on the server (provider rate limits); `?refresh=1` asks for a fresh load. */
export const GET = json(async (req: Request) => listMyMergeRequests({ refresh: new URL(req.url).searchParams.get("refresh") === "1" }));
