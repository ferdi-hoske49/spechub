import type { NextRequest } from "next/server";
import { json } from "@/lib/api/handler";
import { listModels, listProviders } from "@/lib/agent/model";

export const dynamic = "force-dynamic";

export const GET = json(async (req: NextRequest) => {
  const provider = req.nextUrl.searchParams.get("provider");
  return { providers: listProviders(), models: provider ? listModels(provider) : [] };
});
