import "server-only";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError } from "@/lib/errors";
import { getReviewConfig } from "@/lib/settings";
import type { SkillView } from "./types";

/**
 * Review skills: Claude Code style skill directories (`<name>/SKILL.md` + supporting files). Sources, highest priority first:
 *  1. directories configured in Settings → Code review (or SPECHUB_REVIEW_SKILL_DIRS),
 *  2. ~/.claude/skills of the user running SpecHub (if it exists),
 *  3. skills/ shipped with SpecHub (the default "code-review" skill).
 * A skill is copied into the review workspace, so the read-only agent can open its supporting files.
 */
export interface SkillInfo extends SkillView {
  dir: string;
  /** SKILL.md without the frontmatter. */
  body: string;
}

const MAX_SKILL_BYTES = 2 * 1024 * 1024;

export function bundledSkillsDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), "skills");
}

function expandHome(p: string): string {
  return p.replace(/^~(?=\/|$)/, os.homedir());
}

/** Minimal frontmatter reader for `name:` and `description:` (plain, quoted, or `|` / `>` blocks). */
export function parseSkillMarkdown(md: string): { name: string | null; description: string; body: string } {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { name: null, description: "", body: md };
  const fields: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value === "|" || value === ">" || value === "|-" || value === ">-") {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1] === "")) block.push(lines[++i].trim());
      value = block.join(value.startsWith("|") ? "\n" : " ").trim();
    }
    fields[kv[1]] = value.replace(/^(["'])([\s\S]*)\1$/, "$2");
  }
  return { name: fields.name || null, description: fields.description ?? "", body: md.slice(m[0].length) };
}

async function readSkill(dir: string, source: string): Promise<SkillInfo | null> {
  try {
    const md = await fs.readFile(path.join(dir, "SKILL.md"), "utf8");
    const { name, description, body } = parseSkillMarkdown(md);
    return { name: name || path.basename(dir), description: description.replace(/\s+/g, " ").trim(), source, dir, body };
  } catch {
    return null;
  }
}

async function skillsIn(root: string, source: string): Promise<SkillInfo[]> {
  if (!fsSync.existsSync(root)) return [];
  const own = await readSkill(root, source); // the directory itself is a skill
  if (own) return [own];
  let entries: fsSync.Dirent[] = [];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SkillInfo[] = [];
  for (const e of entries) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const s = await readSkill(path.join(root, e.name), source);
    if (s) out.push(s);
  }
  return out;
}

export async function listSkills(): Promise<SkillInfo[]> {
  const cfg = await getReviewConfig();
  const home = path.join(os.homedir(), ".claude", "skills");
  const roots: { dir: string; source: string }[] = [
    ...cfg.skillDirs.map((d) => ({ dir: path.resolve(expandHome(d)), source: d })),
    { dir: home, source: "~/.claude/skills" },
    { dir: bundledSkillsDir(), source: "bundled" },
  ];
  const seen = new Set<string>();
  const out: SkillInfo[] = [];
  for (const r of roots) {
    for (const s of await skillsIn(r.dir, r.source)) {
      if (seen.has(s.name)) continue; // the first source wins
      seen.add(s.name);
      out.push(s);
    }
  }
  return out.sort((a, b) => (a.source === "bundled" ? 1 : 0) - (b.source === "bundled" ? 1 : 0) || a.name.localeCompare(b.name));
}

export async function resolveSkill(name: string): Promise<SkillInfo> {
  const skill = (await listSkills()).find((s) => s.name === name);
  if (!skill) throw new AppError(`Review skill "${name}" not found. Add its directory in Settings → Code review.`, 404);
  return skill;
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) total += (await fs.stat(p)).size;
    if (total > MAX_SKILL_BYTES) break;
  }
  return total;
}

/** Copies the skill (SKILL.md + supporting files, no symlinks) to `dest`. */
export async function copySkill(skill: SkillInfo, dest: string): Promise<void> {
  if ((await dirSize(skill.dir)) > MAX_SKILL_BYTES) {
    // Very large skill folders: only the instructions themselves.
    await fs.mkdir(dest, { recursive: true });
    await fs.copyFile(path.join(skill.dir, "SKILL.md"), path.join(dest, "SKILL.md"));
    return;
  }
  await fs.cp(skill.dir, dest, {
    recursive: true,
    dereference: false,
    filter: (src) => {
      const base = path.basename(src);
      if (base === "node_modules" || base === ".git") return false;
      try {
        return !fsSync.lstatSync(src).isSymbolicLink();
      } catch {
        return false;
      }
    },
  });
}
