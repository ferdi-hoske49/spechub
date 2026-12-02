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

export async function listArtifacts(specChangeId: string) {
  return db.specArtifact.findMany({
    where: { specChangeId, deleted: false },
    orderBy: { filePath: "asc" },
  });
}

/**
 * Writes an artifact on behalf of agent run `runId`.
 * The first time a run touches a file, the prior state is captured in previousContent (null = did not exist),
 * which gives a single-level undo of the whole run.
 */
export async function writeArtifact(specChangeId: string, runId: string | null, filePath: string, content: string): Promise<ArtifactAction | null> {
  const existing = await db.specArtifact.findUnique({ where: { specChangeId_filePath: { specChangeId, filePath } } });
  const normalized = content.endsWith("\n") ? content : content + "\n";
  if (!existing) {
    await db.specArtifact.create({
      data: { specChangeId, filePath, content: normalized, previousContent: null, lastRunId: runId },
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

export async function deleteArtifact(specChangeId: string, runId: string | null, filePath: string): Promise<boolean> {
  const existing = await db.specArtifact.findUnique({ where: { specChangeId_filePath: { specChangeId, filePath } } });
  if (!existing || existing.deleted) return false;
  const firstTouch = runId !== null && existing.lastRunId !== runId;
  await db.specArtifact.update({
    where: { id: existing.id },
    data: { deleted: true, ...(firstTouch ? { previousContent: existing.content, lastRunId: runId } : {}) },
  });
  return true;
}

/** Net effect of a run, compared against the captured previous state. */
export async function runChanges(specChangeId: string, runId: string): Promise<{ path: string; action: ArtifactAction }[]> {
  const touched = await db.specArtifact.findMany({ where: { specChangeId, lastRunId: runId }, orderBy: { filePath: "asc" } });
  const result: { path: string; action: ArtifactAction }[] = [];
  for (const a of touched) {
    const existedBefore = a.previousContent !== null;
    if (a.deleted && existedBefore) result.push({ path: a.filePath, action: "deleted" });
    else if (!a.deleted && !existedBefore) result.push({ path: a.filePath, action: "added" });
    else if (!a.deleted && a.previousContent !== a.content) result.push({ path: a.filePath, action: "modified" });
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
