import "server-only";
import { currentWorkspace } from "@/lib/workspace-context";
import { scmFor, type ScmKind } from "@/lib/scm";
import type { MergeRequestActivity, MergeRequestDetail, MergeRequestThread } from "@/lib/scm/types";
import type { AuthorStatus } from "./types";

/* ------------------------------------------------------------------ */
/* Who am I at the provider                                            */
/* ------------------------------------------------------------------ */

const meCache = ((globalThis as { __spechubMe?: Map<string, { login: string | null; at: number }> }).__spechubMe ??= new Map());

/** Login of the token owner (cached for 10 minutes); null if it cannot be determined. */
export async function meOf(kind: ScmKind): Promise<string | null> {
  const key = `${currentWorkspace()}:${kind}`;
  const hit = meCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.login;
  const login = await (await scmFor(kind)).whoami().catch(() => null);
  meCache.set(key, { login, at: Date.now() });
  return login;
}

/* ------------------------------------------------------------------ */
/* Where a request of mine stands                                      */
/* ------------------------------------------------------------------ */

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/** Bots (SonarQube, CI, Renovate, …) comment automatically – that is no reviewer feedback. GitLab: group_/project_<id>_bot_… · GitHub: …[bot]. */
export function isBotUser(user: string): boolean {
  return /^(group|project)_\d+_bot(_|$)/i.test(user) || /\[bot\]$/i.test(user) || /(^|[-_.])bot$/i.test(user);
}

/** Reports of the SonarQube / SonarCloud integration (quality gate, analysis summary): a "sonar" account, or a bot whose note is a Sonar report. Not shown in SpecHub. */
export function isSonarNote(n: { author: string; body: string }): boolean {
  return /sonar/i.test(n.author) || (isBotUser(n.author) && /\bSonar(Qube|Cloud)\b|\bQuality Gate (passed|failed)\b/i.test(n.body));
}

/** Derives the author's view of a request from its threads, formal reviews and last push. Pure – see AuthorState. */
export function computeAuthorStatus(input: { me: string; draft: boolean; threads: MergeRequestThread[]; activity: MergeRequestActivity }): AuthorStatus {
  const me = input.me.toLowerCase();
  const other = (user: string) => !!user && user.toLowerCase() !== me && !isBotUser(user);
  const lastPush = time(input.activity.lastPushAt);

  // Threads waiting for my answer: not resolved and the last human word is someone else's (bot notes are ignored).
  const human = input.threads.map((t) => ({ ...t, notes: t.notes.filter((n) => !isBotUser(n.author)) })).filter((t) => t.notes.length > 0);
  const open = human.filter((t) => t.resolved !== true && other(t.notes[t.notes.length - 1].author));
  let lastActivity = 0;
  for (const t of human) for (const n of t.notes) if (other(n.author)) lastActivity = Math.max(lastActivity, time(n.createdAt));

  // Effective review state per reviewer (events are chronological; a dismissal withdraws the earlier one).
  const effective = new Map<string, { state: "approved" | "changes_requested"; at: number | null }>();
  let reviewed = false;
  for (const e of input.activity.reviews) {
    if (!other(e.user)) continue;
    reviewed = true;
    lastActivity = Math.max(lastActivity, time(e.at));
    if (e.state === "approved" || e.state === "changes_requested") effective.set(e.user, { state: e.state, at: e.at ? time(e.at) : null });
    else if (e.state === "dismissed") effective.delete(e.user);
  }
  const approvedBy = [...effective].filter(([, r]) => r.state === "approved" && (r.at === null || !lastPush || r.at >= lastPush)).map(([u]) => u);
  const changesRequested = [...effective].filter(([, r]) => r.state === "changes_requested");

  let lastFeedback = 0;
  for (const t of open) lastFeedback = Math.max(lastFeedback, time(t.notes[t.notes.length - 1].createdAt));
  for (const [, r] of changesRequested) lastFeedback = Math.max(lastFeedback, r.at ?? 0);
  const hasOpenFeedback = open.length > 0 || changesRequested.length > 0;
  const reference = hasOpenFeedback ? lastFeedback : lastActivity;
  const pushedAfterFeedback = !!lastPush && !!reference && lastPush > reference;

  const base = {
    openThreads: open.length,
    approvedBy,
    changesRequestedBy: changesRequested.map(([u]) => u),
    pushedAfterFeedback,
    lastPushAt: input.activity.lastPushAt,
  };
  if (input.draft) return { state: "draft", ...base };
  if (hasOpenFeedback) return { state: pushedAfterFeedback ? "re-review" : "feedback", ...base };
  if (approvedBy.length) return { state: "approved", ...base };
  if (reviewed || lastActivity > 0) return { state: "re-review", ...base };
  return { state: "waiting", ...base };
}

const TTL_MS = 60_000;
const statusCache = ((globalThis as { __spechubAuthorStatus?: Map<string, { value: AuthorStatus; at: number }> }).__spechubAuthorStatus ??= new Map());

/**
 * Author status of an open request (cached briefly; a new push, comment or approval changes `updatedAt` / the head and
 * with it the cache key). null when my login is unknown.
 */
export async function authorStatusOf(mr: MergeRequestDetail): Promise<AuthorStatus | null> {
  const key = `${currentWorkspace()}:${mr.provider}:${mr.repository.toLowerCase()}#${mr.number}:${mr.headSha}:${mr.updatedAt}:${mr.draft}`;
  const hit = statusCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const me = await meOf(mr.provider);
  if (!me) return null;
  const scm = await scmFor(mr.provider);
  // One after the other: parallel bursts are what trips GitHub's secondary rate limit.
  const threads = await scm.listMergeRequestThreads(mr.repository, mr.number, mr.url);
  const activity = await scm.getMergeRequestActivity(mr.repository, mr.number, mr.headSha);
  const value = computeAuthorStatus({ me, draft: mr.draft, threads, activity });
  if (statusCache.size > 500) for (const [k, v] of statusCache) if (Date.now() - v.at > TTL_MS) statusCache.delete(k);
  statusCache.set(key, { value, at: Date.now() });
  return value;
}
