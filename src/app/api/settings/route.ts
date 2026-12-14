import { json, readJson } from "@/lib/api/handler";
import { getPublicSettings, updateSettings, type SettingsInput } from "@/lib/settings";
import { invalidateMergeRequestCache } from "@/lib/review/service";

export const dynamic = "force-dynamic";

export const GET = json(async () => getPublicSettings());

export const PUT = json(async (req: Request) => {
  const body = await readJson<SettingsInput>(req);
  if (body.jiraAuthType && !["cloud", "datacenter", "crowd"].includes(body.jiraAuthType)) body.jiraAuthType = "cloud";
  const saved = await updateSettings(body);
  invalidateMergeRequestCache(); // tokens / URLs may have changed
  return saved;
});
