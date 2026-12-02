import { json, readJson } from "@/lib/api/handler";
import { getPublicSettings, updateSettings, type SettingsInput } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const GET = json(async () => getPublicSettings());

export const PUT = json(async (req: Request) => {
  const body = await readJson<SettingsInput>(req);
  if (body.jiraAuthType && !["cloud", "datacenter", "crowd"].includes(body.jiraAuthType)) body.jiraAuthType = "cloud";
  if (body.jiraBoardId !== undefined && body.jiraBoardId !== null) body.jiraBoardId = Number(body.jiraBoardId) || null;
  return updateSettings(body);
});
