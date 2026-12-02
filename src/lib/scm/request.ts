import "server-only";
import { AppError } from "@/lib/errors";
import { isScmKind, scmFor } from "@/lib/scm";

/** Body accepted by the SCM helper routes. url/token are unsaved form values (blank = stored value). */
export interface ScmRequestBody {
  provider?: string;
  url?: string;
  token?: string;
  repository?: string;
  baseBranch?: string;
}

export async function scmFromBody(b: ScmRequestBody) {
  const provider = b.provider ?? "github";
  if (!isScmKind(provider)) throw new AppError(`Unknown provider "${provider}".`);
  return scmFor(provider, { url: b.url?.trim() || undefined, token: b.token?.trim() || undefined });
}
