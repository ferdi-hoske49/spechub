import "server-only";
import { db } from "@/lib/db";

export type ArtifactAction = "added" | "modified" | "deleted";

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Validates/normalizes an artifact path relative to openspec/changes/<changeId>/. */
export function normalizeArtifactPath(input: string): string {
  const p = input
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^openspec\/changes\/[^/]+\//, ""); // tolerate full repo paths
  if (!p || p.startsWith("/") || p.split("/").some((s) => s === ".." || s === "")) {
    throw new Error(`Invalid artifact path "${input}".`);
  }
  if (p === ".openspec.yaml") return p;
  if (!p.endsWith(".md")) throw new Error(`Artifact "${input}" must be a Markdown file (or .openspec.yaml).`);
  if (p.split("/").length > 6) throw new Error(`Artifact path "${input}" is nested too deeply.`);
  if (p.startsWith("specs/")) {
    const segs = p.split("/");
    if (segs.length < 3 || segs[segs.length - 1] !== "spec.md") {
      throw new Error(`Spec deltas must be written to specs/<capability-path>/spec.md (got "${input}").`);
    }
    const bad = segs.slice(1, -1).find((s) => !KEBAB.test(s));
    if (bad) throw new Error(`Capability path segment "${bad}" must be kebab-case.`);
  }
  return p;
}

/** Artifacts of a change – all repositories, or only those of `repoKey` ("<provider>:<fullName>"). */
export async function listArtifacts(specChangeId: string, repoKey?: string) {
  return db.specArtifact.findMany({
    where: { specChangeId, deleted: false, ...(repoKey !== undefined ? { repoKey } : {}) },
    orderBy: [{ repoKey: "asc" }, { filePath: "asc" }],
  });
}

/** Repository keys that currently have at least one artifact. */
export async function artifactRepoKeys(specChangeId: string): Promise<string[]> {
  const rows = await db.specArtifact.findMany({ where: { specChangeId, deleted: false }, select: { repoKey: true }, distinct: ["repoKey"] });
  return rows.map((r) => r.repoKey).sort();
}

/**
 * Writes an artifact on behalf of agent run `runId`.
 * The first time a run touches a file, the prior state is captured in previousContent (null = did not exist),
 * which gives a single-level undo of the whole run.
 */
export async function writeArtifact(
  specChangeId: string,
  repoKey: string,
  runId: string | null,
  filePath: string,
  content: string,
): Promise<ArtifactAction | null> {
  const existing = await db.specArtifact.findUnique({ where: { specChangeId_repoKey_filePath: { specChangeId, repoKey, filePath } } });
  const normalized = content.endsWith("\n") ? content : content + "\n";
  if (!existing) {
    await db.specArtifact.create({
      data: { specChangeId, repoKey, filePath, content: normalized, previousContent: null, lastRunId: runId },
    });
    return "added";
  }
  if (!existing.deleted && existing.content === normalized) return null;
  const firstTouch = runId !== null && existing.lastRunId !== runId;
  await db.specArtifact.update({
    where: { id: existing.id },
    data: {
      content: normalized,
      deleted: false,
      ...(firstTouch ? { previousContent: existing.deleted ? null : existing.content, lastRunId: runId } : {}),
    },
  });
  return existing.deleted ? "added" : "modified";
}

export async function deleteArtifact(specChangeId: string, repoKey: string, runId: string | null, filePath: string): Promise<boolean> {
  const existing = await db.specArtifact.findUnique({ where: { specChangeId_repoKey_filePath: { specChangeId, repoKey, filePath } } });
  if (!existing || existing.deleted) return false;
  const firstTouch = runId !== null && existing.lastRunId !== runId;
  await db.specArtifact.update({
    where: { id: existing.id },
    data: { deleted: true, ...(firstTouch ? { previousContent: existing.content, lastRunId: runId } : {}) },
  });
  return true;
}

/** Net effect of a run, compared against the captured previous state. */
export async function runChanges(specChangeId: string, runId: string): Promise<{ repoKey: string; path: string; action: ArtifactAction }[]> {
  const touched = await db.specArtifact.findMany({ where: { specChangeId, lastRunId: runId }, orderBy: [{ repoKey: "asc" }, { filePath: "asc" }] });
  const result: { repoKey: string; path: string; action: ArtifactAction }[] = [];
  for (const a of touched) {
    const existedBefore = a.previousContent !== null;
    const base = { repoKey: a.repoKey, path: a.filePath };
    if (a.deleted && existedBefore) result.push({ ...base, action: "deleted" });
    else if (!a.deleted && !existedBefore) result.push({ ...base, action: "added" });
    else if (!a.deleted && a.previousContent !== a.content) result.push({ ...base, action: "modified" });
  }
  return result;
}

/** Reverts every artifact touched by `runId` to its previous state. */
export async function undoRun(specChangeId: string, runId: string) {
  const touched = await db.specArtifact.findMany({ where: { specChangeId, lastRunId: runId } });
  await db.$transaction(
    touched.map((a) =>
      a.previousContent === null
        ? db.specArtifact.delete({ where: { id: a.id } })
        : db.specArtifact.update({
            where: { id: a.id },
            data: { content: a.previousContent, deleted: false, previousContent: null, lastRunId: null },
          }),
    ),
  );
  return touched.length;
}
