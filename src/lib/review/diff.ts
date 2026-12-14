// Unified-diff helpers shared by the SCM providers, the review agent's tools and the UI (no server-only imports).

export type PatchLineType = "hunk" | "add" | "del" | "context" | "meta";

export interface PatchLine {
  type: PatchLineType;
  /** Line number in the old file (del / context). */
  oldLine: number | null;
  /** Line number in the new file (add / context). */
  newLine: number | null;
  text: string;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Parses the hunks of a unified diff (GitHub `patch`, GitLab `diff`). File headers (diff --git, ---, +++) are skipped. */
export function parsePatch(patch: string | null | undefined): PatchLine[] {
  if (!patch) return [];
  const out: PatchLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const lines = patch.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const raw of lines) {
    const h = raw.match(HUNK_RE);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[3]);
      inHunk = true;
      out.push({ type: "hunk", oldLine: null, newLine: null, text: raw });
      continue;
    }
    if (!inHunk) continue; // headers before the first hunk
    if (raw.startsWith("\\")) {
      out.push({ type: "meta", oldLine: null, newLine: null, text: raw }); // "\ No newline at end of file"
      continue;
    }
    const sign = raw[0];
    const text = raw.slice(1);
    if (sign === "+") out.push({ type: "add", oldLine: null, newLine: newNo++, text });
    else if (sign === "-") out.push({ type: "del", oldLine: oldNo++, newLine: null, text });
    else out.push({ type: "context", oldLine: oldNo++, newLine: newNo++, text: sign === " " ? text : raw });
  }
  return out;
}

export function countChanges(patch: string | null | undefined): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const l of parsePatch(patch)) {
    if (l.type === "add") additions++;
    else if (l.type === "del") deletions++;
  }
  return { additions, deletions };
}

/** The diff line a comment on `line` (new or old side) attaches to, or null when the line is not part of the diff. */
export function locateLine(lines: PatchLine[], side: "new" | "old", line: number): PatchLine | null {
  return lines.find((l) => (side === "new" ? l.newLine === line : l.oldLine === line && l.type === "del")) ?? null;
}

/** Human-readable line ranges of the diff on one side, e.g. "12–30, 88–95" (for tool error messages). */
export function commentableRanges(lines: PatchLine[], side: "new" | "old"): string {
  const nums = lines
    .filter((l) => (side === "new" ? l.newLine !== null : l.type === "del"))
    .map((l) => (side === "new" ? l.newLine! : l.oldLine!));
  const ranges: [number, number][] = [];
  for (const n of nums) {
    const last = ranges[ranges.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else ranges.push([n, n]);
  }
  return ranges.map(([a, b]) => (a === b ? String(a) : `${a}–${b}`)).join(", ") || "none";
}
