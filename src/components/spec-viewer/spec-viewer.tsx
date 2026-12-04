"use client";

import { useMemo, useState } from "react";
import { Check, Copy, FileText, Folder, GitBranch, GitCompare, Code2, Eye } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/markdown";
import { cn } from "@/lib/utils";
import { lineDiff } from "@/lib/client/diff";
import type { ArtifactChange, SpecArtifactView } from "@/lib/specs/types";

type Mode = "rendered" | "source" | "diff";

const ORDER = ["proposal.md", "specs", "design.md", "tasks.md", ".openspec.yaml"];

function sortKey(p: string) {
  const top = p.startsWith("specs/") ? "specs" : p;
  const idx = ORDER.indexOf(top);
  return `${idx < 0 ? 9 : idx}-${p}`;
}

const ACTION_STYLE: Record<ArtifactChange["action"], { label: string; cls: string }> = {
  added: { label: "Added", cls: "text-emerald-700 bg-emerald-100 dark:text-emerald-300 dark:bg-emerald-950" },
  modified: { label: "Modified", cls: "text-amber-700 bg-amber-100 dark:text-amber-300 dark:bg-amber-950" },
  deleted: { label: "Deleted", cls: "text-red-700 bg-red-100 dark:text-red-300 dark:bg-red-950" },
};

const idOf = (a: { repoKey: string; filePath: string }) => `${a.repoKey}\u0000${a.filePath}`;

export function SpecViewer({
  changeId,
  artifacts,
  lastRunChanges,
}: {
  changeId: string;
  artifacts: SpecArtifactView[];
  lastRunChanges: ArtifactChange[];
}) {
  // Grouped by repository (multi-repository changes have one OpenSpec change per affected repository).
  const groups = useMemo(() => {
    const byRepo = new Map<string, { repoKey: string; repository: string; files: SpecArtifactView[] }>();
    for (const a of artifacts) {
      const g = byRepo.get(a.repoKey) ?? { repoKey: a.repoKey, repository: a.repository, files: [] };
      g.files.push(a);
      byRepo.set(a.repoKey, g);
    }
    for (const g of byRepo.values()) g.files.sort((a, b) => sortKey(a.filePath).localeCompare(sortKey(b.filePath)));
    return [...byRepo.values()];
  }, [artifacts]);
  const files = useMemo(() => groups.flatMap((g) => g.files), [groups]);
  const multi = groups.length > 1;
  const [selectedRaw, setSelected] = useState<string | null>(files[0] ? idOf(files[0]) : null);
  const selected = files.some((f) => idOf(f) === selectedRaw) ? selectedRaw : files[0] ? idOf(files[0]) : null;
  const [mode, setMode] = useState<Mode>("rendered");
  const [copied, setCopied] = useState(false);

  const current = files.find((f) => idOf(f) === selected) ?? null;
  const changeOf = (a: { repository: string; filePath: string }) =>
    lastRunChanges.find((c) => c.path === a.filePath && (!c.repository || !multi || c.repository === a.repository))?.action;
  const deletedOf = (repository: string) => lastRunChanges.filter((c) => c.action === "deleted" && (!multi || !c.repository || c.repository === repository));
  const canDiff = !!current?.changedInLastRun;
  const effectiveMode: Mode = mode === "diff" && !canDiff ? "rendered" : mode;
  const currentAction = current ? changeOf(current) : undefined;

  const copy = async () => {
    if (!current) return;
    await navigator.clipboard.writeText(current.content);
    setCopied(true);
    toast.success(`Copied ${current.filePath}`);
    setTimeout(() => setCopied(false), 1500);
  };

  if (!files.length) return <p className="p-6 text-sm text-muted-foreground">No artifacts yet.</p>;

  return (
    <div className="flex min-h-[480px] overflow-hidden rounded-lg border bg-background">
      <nav className="w-64 shrink-0 space-y-2 overflow-y-auto border-r bg-muted/30 p-2 text-sm">
        {groups.map((g) => (
          <div key={g.repoKey}>
            {multi && (
              <div className="flex items-center gap-1.5 px-2 pt-1 text-[11px] font-semibold" title={g.repository}>
                <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{g.repository}</span>
              </div>
            )}
            <div className="mb-1 flex items-center gap-1.5 px-2 py-1 text-[11px] text-muted-foreground" title={`openspec/changes/${changeId}/`}>
              <Folder className="size-3.5 shrink-0" />
              <span className="truncate font-mono">{changeId}/</span>
            </div>
            <ul className="space-y-0.5">
              {g.files.map((f) => {
                const action = changeOf(f);
                const depth = f.filePath.split("/").length - 1;
                const id = idOf(f);
                return (
                  <li key={id}>
                    <button
                      onClick={() => setSelected(id)}
                      className={cn(
                        "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted",
                        selected === id && "bg-muted font-medium",
                      )}
                      style={{ paddingLeft: 8 + depth * 8 }}
                      title={f.filePath}
                    >
                      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{f.filePath}</span>
                      {action && <span className={cn("size-1.5 shrink-0 rounded-full", action === "added" ? "bg-emerald-500" : "bg-amber-500")} />}
                    </button>
                  </li>
                );
              })}
              {deletedOf(g.repository).map((d) => (
                <li key={`del-${d.path}`} className="flex items-center gap-1.5 px-2 py-1 font-mono text-[12px] text-muted-foreground line-through">
                  <FileText className="size-3.5 shrink-0" />
                  <span className="truncate">{d.path}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-3 py-1.5">
          <span className="truncate font-mono text-xs text-muted-foreground">
            {multi && current ? `${current.repository} · ` : ""}
            {current?.filePath}
          </span>
          {currentAction && <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", ACTION_STYLE[currentAction].cls)}>{ACTION_STYLE[currentAction].label} in last run</span>}
          <span className="flex-1" />
          <div className="flex items-center rounded-md border p-0.5">
            <ModeButton active={effectiveMode === "rendered"} onClick={() => setMode("rendered")} icon={Eye} label="Rendered" />
            <ModeButton active={effectiveMode === "source"} onClick={() => setMode("source")} icon={Code2} label="Source" />
            <ModeButton active={effectiveMode === "diff"} onClick={() => setMode("diff")} icon={GitCompare} label="Diff" disabled={!canDiff} />
          </div>
          <Button variant="ghost" size="icon-sm" onClick={copy} title="Copy file as Markdown">
            {copied ? <Check /> : <Copy />}
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-5">
          {current && effectiveMode === "rendered" && !current.filePath.endsWith(".yaml") && <Markdown>{current.content}</Markdown>}
          {current && (effectiveMode === "source" || (effectiveMode === "rendered" && current.filePath.endsWith(".yaml"))) && (
            <pre className="font-mono text-[12px] leading-relaxed whitespace-pre-wrap">{current.content}</pre>
          )}
          {current && effectiveMode === "diff" && <DiffView before={current.previousContent ?? ""} after={current.content} />}
        </div>
      </div>
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  icon: Icon,
  label,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  icon: typeof Eye;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={disabled ? "Only available for files changed in the last agent run" : label}
      className={cn(
        "flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40",
        active && "bg-muted text-foreground",
      )}
    >
      <Icon className="size-3" />
      {label}
    </button>
  );
}

export function DiffView({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => lineDiff(before, after), [before, after]);
  return (
    <pre className="font-mono text-[12px] leading-relaxed">
      {lines.map((l, i) => (
        <div
          key={i}
          className={cn(
            "px-2 whitespace-pre-wrap",
            l.type === "add" && "bg-emerald-100/70 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
            l.type === "del" && "bg-red-100/70 text-red-900 line-through decoration-red-400/60 dark:bg-red-950 dark:text-red-200",
          )}
        >
          <span className="mr-2 inline-block w-3 text-muted-foreground select-none">{l.type === "add" ? "+" : l.type === "del" ? "−" : " "}</span>
          {l.text || " "}
        </div>
      ))}
    </pre>
  );
}
