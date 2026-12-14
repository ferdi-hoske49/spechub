"use client";

import { useEffect, useMemo, useRef } from "react";
import {
  Brain,
  CheckCircle2,
  FilePen,
  FileSearch,
  FolderTree,
  Loader2,
  Search,
  ShieldCheck,
  Ticket,
  Trash2,
  XCircle,
  Info,
  BookOpen,
  Terminal,
  FileText,
  ListTodo,
  Bot,
  FlaskConical,
  ListChecks,
  Package,
  AlertTriangle,
  GitPullRequest,
  MessageSquarePlus,
  Star,
  History,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { ClientRunEvent } from "@/hooks/use-run-events";

const TOOL_ICON: Record<string, typeof Brain> = {
  get_jira_issue: Ticket,
  list_repository_files: FolderTree,
  read_repository_file: FileSearch,
  search_repository: Search,
  read_specs: BookOpen,
  write_spec: FilePen,
  delete_spec: Trash2,
  validate_specs: ShieldCheck,
  // Claude Code (implementation runs)
  Bash: Terminal,
  Read: FileText,
  Write: FilePen,
  Edit: FilePen,
  MultiEdit: FilePen,
  NotebookEdit: FilePen,
  Glob: FolderTree,
  Grep: Search,
  TodoWrite: ListTodo,
  Agent: Bot,
  Task: Bot,
  run_checks: FlaskConical,
  task_progress: ListChecks,
  // Code review runs
  get_merge_request: GitPullRequest,
  add_review_comment: MessageSquarePlus,
  list_review_comments: ListChecks,
  delete_review_comment: Trash2,
  submit_review: Star,
  get_previous_review: History,
  assess_previous_finding: ListChecks,
};

const STAGE_LABEL: Record<string, string> = { setup: "setup", baseline: "baseline", gate: "gate", agent: "check" };

type Item =
  | { kind: "status"; message: string }
  | { kind: "text"; text: string }
  | { kind: "thinking" }
  | { kind: "tool"; id: string; name: string; args: string; done: boolean; isError: boolean; summary: string }
  | { kind: "validation"; valid: boolean; errors: number; warnings: number }
  | { kind: "check"; id: string; repository: string; name: string; command: string; stage: string; done: boolean; ok: boolean; exitCode: number | null; durationMs: number }
  | { kind: "done"; status: string; error?: string };

function toItems(events: ClientRunEvent[]): Item[] {
  const items: Item[] = [];
  const tools = new Map<string, Extract<Item, { kind: "tool" }>>();
  const checks = new Map<string, Extract<Item, { kind: "check" }>>();
  for (const e of events) {
    switch (e.type) {
      case "status":
        items.push({ kind: "status", message: e.message });
        break;
      case "text":
        if (e.delta.trim()) items.push({ kind: "text", text: e.delta.trim() });
        break;
      case "thinking":
        if (items[items.length - 1]?.kind !== "thinking") items.push({ kind: "thinking" });
        break;
      case "tool_start": {
        const t = { kind: "tool" as const, id: e.id, name: e.name, args: e.args, done: false, isError: false, summary: "" };
        tools.set(e.id, t);
        items.push(t);
        break;
      }
      case "tool_end": {
        const t = tools.get(e.id);
        if (t) Object.assign(t, { done: true, isError: e.isError, summary: e.summary });
        break;
      }
      case "check": {
        if (e.phase === "start") {
          const c = { kind: "check" as const, id: e.id, repository: e.repository, name: e.name, command: e.command, stage: e.stage, done: false, ok: false, exitCode: null, durationMs: 0 };
          checks.set(e.id, c);
          items.push(c);
        } else {
          const c = checks.get(e.id);
          if (c) Object.assign(c, { done: true, ok: !!e.ok, exitCode: e.exitCode ?? null, durationMs: e.durationMs ?? 0 });
        }
        break;
      }
      case "validation":
        items.push({ kind: "validation", valid: e.valid, errors: e.errors, warnings: e.warnings });
        break;
      case "done":
        items.push({ kind: "done", status: e.status, error: e.error });
        break;
    }
  }
  // merge consecutive text chunks
  return items.reduce<Item[]>((acc, it) => {
    const last = acc[acc.length - 1];
    if (it.kind === "text" && last?.kind === "text") last.text += "\n\n" + it.text;
    else acc.push(it.kind === "tool" || it.kind === "check" ? it : { ...it });
    return acc;
  }, []);
}

export function AgentActivity({ events, active, className }: { events: ClientRunEvent[]; active: boolean; className?: string }) {
  const items = useMemo(() => toItems(events), [events]);
  const endRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const c = containerRef.current;
    if (!c) return;
    const nearBottom = c.scrollHeight - c.scrollTop - c.clientHeight < 160;
    if (nearBottom) endRef.current?.scrollIntoView({ block: "end" });
  }, [items]);

  return (
    <div ref={containerRef} className={cn("max-h-[420px] overflow-y-auto rounded-lg border bg-muted/30 p-3 font-mono text-[12px]", className)}>
      {items.length === 0 && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Waiting for agent…
        </div>
      )}
      <ul className="space-y-1.5">
        {items.map((it, i) => (
          <li key={i}>
            <ItemRow item={it} last={i === items.length - 1} active={active} />
          </li>
        ))}
      </ul>
      {active && items.length > 0 && items[items.length - 1].kind !== "done" && (
        <div className="mt-2 flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> working…
        </div>
      )}
      <div ref={endRef} />
    </div>
  );
}

function ItemRow({ item, last, active }: { item: Item; last: boolean; active: boolean }) {
  switch (item.kind) {
    case "status":
      return (
        <div className="flex items-start gap-2 text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>{item.message}</span>
        </div>
      );
    case "thinking":
      return (
        <div className="flex items-center gap-2 text-muted-foreground italic">
          <Brain className={cn("size-3.5 shrink-0", last && active && "animate-pulse")} /> thinking…
        </div>
      );
    case "text":
      return <div className="rounded-md bg-background px-2.5 py-2 font-sans text-[13px] leading-relaxed whitespace-pre-wrap">{item.text}</div>;
    case "tool": {
      const Icon = TOOL_ICON[item.name] ?? Info;
      return (
        <div className="flex items-start gap-2">
          {item.done ? (
            item.isError ? (
              <XCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" />
            ) : (
              <Icon className="mt-0.5 size-3.5 shrink-0 text-primary" />
            )
          ) : (
            <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-muted-foreground" />
          )}
          <div className="min-w-0">
            <span className="font-semibold">{item.name}</span> <span className="break-all text-muted-foreground">{item.args}</span>
            {item.summary && <div className={cn("truncate text-muted-foreground", item.isError && "text-red-600")}>↳ {item.summary}</div>}
          </div>
        </div>
      );
    }
    case "check": {
      const Icon = item.stage === "setup" ? Package : FlaskConical;
      const failedBaseline = item.stage === "baseline" && item.done && !item.ok;
      return (
        <div className="flex items-start gap-2">
          {!item.done ? (
            <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-muted-foreground" />
          ) : item.ok ? (
            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
          ) : failedBaseline ? (
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
          ) : (
            <XCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" />
          )}
          <div className="min-w-0">
            <Icon className="mr-1 inline size-3 text-muted-foreground" />
            <span className="text-muted-foreground">[{STAGE_LABEL[item.stage] ?? item.stage}]</span> <span className="font-semibold">{item.repository}</span> · {item.name}{" "}
            <span className="break-all text-muted-foreground">{item.command}</span>
            {item.done && (
              <span className={cn("ml-1", item.ok ? "text-muted-foreground" : failedBaseline ? "text-amber-700" : "text-red-600")}>
                {item.ok ? "ok" : `exit ${item.exitCode ?? "?"}`} · {Math.round(item.durationMs / 1000)}s{failedBaseline ? " (already failing before the change)" : ""}
              </span>
            )}
          </div>
        </div>
      );
    }
    case "validation":
      return (
        <div className={cn("flex items-center gap-2", item.valid ? "text-emerald-700 dark:text-emerald-400" : "text-red-600")}>
          {item.valid ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
          OpenSpec validation {item.valid ? "passed" : "failed"} ({item.errors} errors, {item.warnings} warnings)
        </div>
      );
    case "done":
      return (
        <div
          className={cn(
            "flex items-center gap-2 font-semibold",
            item.status === "SUCCEEDED" ? "text-emerald-700 dark:text-emerald-400" : item.status === "CANCELLED" ? "text-muted-foreground" : "text-red-600",
          )}
        >
          {item.status === "SUCCEEDED" ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
          Run {item.status.toLowerCase()}
          {item.error ? `: ${item.error}` : ""}
        </div>
      );
  }
}
