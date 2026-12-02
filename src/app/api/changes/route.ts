import { json } from "@/lib/api/handler";
import { listChangeSummaries } from "@/lib/specs/service";

export const dynamic = "force-dynamic";

export const GET = json(async () => ({ changes: await listChangeSummaries() }));
