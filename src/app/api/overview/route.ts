import { json } from "@/lib/api/handler";
import { buildOverview } from "@/lib/overview/service";
import { workspaceOf } from "@/lib/workspaces";

export const dynamic = "force-dynamic";

/** Pipeline overview of a workspace: every ticket with its stage. ?workspace=dev|sihu */
export const GET = json(async (req: Request) => buildOverview(workspaceOf(new URL(req.url).searchParams.get("workspace"))));
