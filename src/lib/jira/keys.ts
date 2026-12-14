// Ticket keys in branch names / titles (shared between client and server).

/** Ticket keys in a text: feat/FITUT-818-detail-page → FITUT-818 (case-insensitive, upper-cased, in order of appearance). */
export function issueKeysIn(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of (text ?? "").matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9_]*)-(\d+)(?!\d)/g)) out.push(`${m[1].toUpperCase()}-${m[2]}`);
  return [...new Set(out)];
}
