import "server-only";
import { db } from "@/lib/db";
import type { ChangeRepo } from "@/generated/prisma/client";
import { isScmKind, repoKeyOf, type RepoKey, type ScmKind } from "@/lib/scm/types";
import { artifactRepoKeys } from "./artifacts";

export type { ChangeRepo } from "@/generated/prisma/client";

export function changeRepoKey(r: { provider: string; fullName: string }): string {
  return repoKeyOf({ provider: (isScmKind(r.provider) ? r.provider : "github") as ScmKind, fullName: r.fullName });
}

export function changeRepoRef(r: { provider: string; fullName: string }): RepoKey {
  return { provider: (isScmKind(r.provider) ? r.provider : "github") as ScmKind, fullName: r.fullName };
}

/** All repositories of a change, primary repository first. */
export async function listChangeRepos(specChangeId: string, primary?: RepoKey): Promise<ChangeRepo[]> {
  const rows = await db.changeRepo.findMany({ where: { specChangeId }, orderBy: { createdAt: "asc" } });
  if (!primary) return rows;
  const key = repoKeyOf(primary);
  return [...rows.filter((r) => changeRepoKey(r) === key), ...rows.filter((r) => changeRepoKey(r) !== key)];
}

/** Repositories of a change that currently have spec artifacts (= the repositories the change is implemented in). */
export async function specRepos(specChangeId: string, primary?: RepoKey): Promise<ChangeRepo[]> {
  const keys = new Set(await artifactRepoKeys(specChangeId));
  return (await listChangeRepos(specChangeId, primary)).filter((r) => keys.has(changeRepoKey(r)));
}

export async function ensureChangeRepo(
  specChangeId: string,
  repo: { provider: ScmKind; fullName: string; baseBranch: string; baseCommitSha?: string | null },
): Promise<ChangeRepo> {
  return db.changeRepo.upsert({
    where: { specChangeId_provider_fullName: { specChangeId, provider: repo.provider, fullName: repo.fullName } },
    create: { specChangeId, provider: repo.provider, fullName: repo.fullName, baseBranch: repo.baseBranch, baseCommitSha: repo.baseCommitSha ?? null },
    update: { baseBranch: repo.baseBranch, ...(repo.baseCommitSha !== undefined ? { baseCommitSha: repo.baseCommitSha } : {}) },
  });
}

/** Removes unpublished repository rows whose specs were all deleted (e.g. after undo). */
export async function pruneChangeRepos(specChangeId: string) {
  const keys = new Set(await artifactRepoKeys(specChangeId));
  const rows = await db.changeRepo.findMany({ where: { specChangeId, branch: null } });
  const stale = rows.filter((r) => !keys.has(changeRepoKey(r)));
  if (stale.length) await db.changeRepo.deleteMany({ where: { id: { in: stale.map((r) => r.id) } } });
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
