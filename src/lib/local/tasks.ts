import type { TaskOwner, TasksView } from "./types";

/** Owner tag right after the task number: "1.2 [human] Create the API key …" (also "[Human]", "[human]:"). */
const OWNER_TAG = /^((?:\d+(?:\.\d+)*\.?\s+)?)\[(human|agent)\]:?\s*/i;

/** Owner and display text of a task's text (as written after the checkbox). Untagged tasks belong to the coding agent. */
export function taskOwner(text: string): { owner: TaskOwner; label: string } {
  const m = text.match(OWNER_TAG);
  if (!m) return { owner: "agent", label: text };
  return { owner: m[2].toLowerCase() === "human" ? "human" : "agent", label: (m[1] + text.slice(m[0].length)).trim() };
}

/** Parses an OpenSpec tasks.md: "## 1. Group" headings and "- [ ] 1.1 Task" / "- [x] …" / "- [ ] 1.2 [human] …" checkboxes. */
export function parseTasks(markdown: string, source: TasksView["source"]): TasksView {
  const groups: TasksView["groups"] = [];
  let current: TasksView["groups"][number] | null = null;
  let total = 0;
  let complete = 0;
  const human = { total: 0, complete: 0 };
  const lines = markdown.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const heading = line.match(/^#{2,3}\s+(.*\S)\s*$/);
    if (heading) {
      current = { title: heading[1].replace(/^\d+(\.\d+)*\.?\s+/, ""), tasks: [] };
      groups.push(current);
      continue;
    }
    const task = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*\S)\s*$/);
    if (!task) continue;
    if (!current) {
      current = { title: "Tasks", tasks: [] };
      groups.push(current);
    }
    const done = task[1] !== " ";
    const { owner, label } = taskOwner(task[2]);
    current.tasks.push({ text: task[2], label, owner, done, line: n });
    total++;
    if (done) complete++;
    if (owner === "human") {
      human.total++;
      if (done) human.complete++;
    }
  }
  return { total, complete, human, groups: groups.filter((g) => g.tasks.length), source };
}

/** tasks.md with the checkbox of one task (0-based `line`, as parseTasks reports it) set; null when that line is not this task any more. */
export function setTaskDone(markdown: string, line: number, text: string, done: boolean): string | null {
  const lines = markdown.split("\n"); // keeps a trailing \r of CRLF files on the line
  const current = lines[line]?.match(/^(\s*[-*]\s+)\[([ xX])\](\s+)(.*\S)\s*$/);
  if (!current || current[4] !== text) return null;
  lines[line] = lines[line].replace(/\[[ xX]\]/, done ? "[x]" : "[ ]");
  return lines.join("\n");
}
