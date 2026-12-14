"use client";

import { HelpCircle, UserRound } from "lucide-react";
import { parseTasks } from "@/lib/local/tasks";
import type { SpecArtifactView } from "@/lib/specs/types";

/** Bullets of the "## Open Questions" section of design.md (placeholders and "None" skipped). */
function openQuestions(design: string): string[] {
  const m = design.match(/^##\s+Open Questions\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
  if (!m) return [];
  return m[1]
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*[-*]\s+(.*\S)/)?.[1] ?? null)
    .filter((l): l is string => !!l && !/^(none|n\/a|-)\.?$/i.test(l.replace(/[*_`]/g, "").trim()))
    .map((l) => l.replace(/^❓\s*/, ""));
}

/**
 * What the draft expects from the developer, before it is published: the [human] tasks of tasks.md (Claude Code skips
 * them) and the open questions of design.md (answered by refining the specs).
 */
export function HumanInvolvement({ artifacts }: { artifacts: SpecArtifactView[] }) {
  const multi = new Set(artifacts.map((a) => a.repoKey)).size > 1;
  const tasks = artifacts
    .filter((a) => a.filePath === "tasks.md")
    .flatMap((a) => parseTasks(a.content, "remote").groups.flatMap((g) => g.tasks.filter((t) => t.owner === "human").map((t) => ({ ...t, repository: a.repository }))));
  const questions = artifacts.filter((a) => a.filePath === "design.md").flatMap((a) => openQuestions(a.content).map((q) => ({ q, repository: a.repository })));
  if (!tasks.length && !questions.length) return null;
  const repo = (r: string) => (multi ? <span className="ml-1.5 text-[11px] text-muted-foreground">· {r}</span> : null);
  return (
    <section className="space-y-3 rounded-xl border border-violet-200 bg-violet-50/50 p-4 shadow-xs dark:border-violet-900 dark:bg-violet-950/20">
      {questions.length > 0 && (
        <div className="space-y-1.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <HelpCircle className="size-4 text-amber-600" /> Open questions ({questions.length})
            <span className="text-xs font-normal text-muted-foreground">answer them with “Refine specs” before publishing</span>
          </h2>
          <ul className="list-disc space-y-0.5 pl-5 text-[13px] leading-snug">
            {questions.map((x, i) => (
              <li key={i}>
                {x.q}
                {repo(x.repository)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {tasks.length > 0 && (
        <div className="space-y-1.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <UserRound className="size-4 text-violet-600" /> Tasks for you ({tasks.length})
            <span className="text-xs font-normal text-muted-foreground">[human] in tasks.md – Claude Code does everything else</span>
          </h2>
          <ul className="list-disc space-y-0.5 pl-5 text-[13px] leading-snug">
            {tasks.map((t, i) => (
              <li key={i}>
                {t.label}
                {repo(t.repository)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
