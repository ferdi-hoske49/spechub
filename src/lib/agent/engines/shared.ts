import "server-only";

/** Short, single-line rendering of tool arguments for the activity feed. */
export function summarizeArgs(name: string, args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  if (name === "write_spec" || name === "delete_spec") return `${args.repository ? `${String(args.repository)}: ` : ""}${String(args.path ?? "")}`;
  const s = Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" ");
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
}

/** First line of a tool result plus the number of further lines. */
export function summarizeText(t: string): string {
  const firstLine = t.split("\n")[0] ?? "";
  const lines = t.split("\n").length;
  return (firstLine.length > 140 ? firstLine.slice(0, 137) + "…" : firstLine) + (lines > 1 ? ` (+${lines - 1} lines)` : "");
}

/** pi uses medium etc.; the Claude API knows effort levels. */
export function thinkingToEffort(level: string): "low" | "medium" | "high" | "xhigh" {
  switch (level) {
    case "xhigh":
      return "xhigh";
    case "high":
      return "high";
    case "medium":
      return "medium";
    default:
      return "low"; // off / minimal / low
  }
}
