"use client";

import { useMemo, useState } from "react";
import { Check, Copy, FileText, Folder, GitCompare, Code2, Eye } from "lucide-react";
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

export function SpecViewer({
  changeId,
  artifacts,
  lastRunChanges,
}: {
  changeId: string;
  artifacts: SpecArtifactView[];
  lastRunChanges: ArtifactChange[];
}) {
  const files = useMemo(() => [...artifacts].sort((a, b) => sortKey(a.filePath).localeCompare(sortKey(b.filePath))), [artifacts]);
  const [selectedRaw, setSelected] = useState<string | null>(files[0]?.filePath ?? null);
  const selected = files.some((f) => f.filePath === selectedRaw) ? selectedRaw : (files[0]?.filePath ?? null);
  const [mode, setMode] = useState<Mode>("rendered");
  const [copied, setCopied] = useState(false);

  const current = files.find((f) => f.filePath === selected) ?? null;
  const changeOf = (p: string) => lastRunChanges.find((c) => c.path === p)?.action;
  const deleted = lastRunChanges.filter((c) => c.action === "deleted");
  const canDiff = !!current?.changedInLastRun;
  const effectiveMode: Mode = mode === "diff" && !canDiff ? "rendered" : mode;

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
      <nav className="w-60 shrink-0 border-r bg-muted/30 p-2 text-sm">
        <div className="mb-1 flex items-center gap-1.5 px-2 py-1 text-[11px] text-muted-foreground" title={`openspec/changes/${changeId}/`}>
          <Folder className="size-3.5 shrink-0" />
          <span className="truncate font-mono">{changeId}/</span>
        </div>
        <ul className="space-y-0.5">
          {files.map((f) => {
            const action = changeOf(f.filePath);
            const depth = f.filePath.split("/").length - 1;
            return (
              <li key={f.filePath}>
                <button
                  onClick={() => setSelected(f.filePath)}
                  className={cn(
                    "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted",
                    selected === f.filePath && "bg-muted font-medium",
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
          {deleted.map((d) => (
            <li key={`del-${d.path}`} className="flex items-center gap-1.5 px-2 py-1 font-mono text-[12px] text-muted-foreground line-through">
              <FileText className="size-3.5 shrink-0" />
              <span className="truncate">{d.path}</span>
            </li>
          ))}
        </ul>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-3 py-1.5">
          <span className="truncate font-mono text-xs text-muted-foreground">{current?.filePath}</span>
          {current && changeOf(current.filePath) && (
            <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", ACTION_STYLE[changeOf(current.filePath)!].cls)}>
              {ACTION_STYLE[changeOf(current.filePath)!].label} in last run
            </span>
          )}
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

function DiffView({ before, after }: { before: string; after: string }) {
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
