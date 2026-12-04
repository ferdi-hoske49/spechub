"use client";

import { AlertCircle, AlertTriangle, Ban, CheckCircle2, CircleDashed, GitBranch, Hammer, Loader2, PencilLine } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ImplStatus, SpecStatus } from "@/lib/specs/types";

export const SPEC_STATUS_META: Record<SpecStatus | "NONE", { label: string; className: string; icon: typeof CheckCircle2 }> = {
  NONE: { label: "No Specs", className: "text-muted-foreground bg-muted", icon: CircleDashed },
  GENERATING: { label: "Generating", className: "text-amber-700 bg-amber-100 dark:bg-amber-950 dark:text-amber-300", icon: Loader2 },
  DRAFT: { label: "Draft", className: "text-blue-700 bg-blue-100 dark:bg-blue-950 dark:text-blue-300", icon: PencilLine },
  PUBLISHED: { label: "Published", className: "text-emerald-700 bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300", icon: GitBranch },
  ERROR: { label: "Error", className: "text-red-700 bg-red-100 dark:bg-red-950 dark:text-red-300", icon: AlertCircle },
};

export function SpecStatusBadge({ status, compact, className }: { status: SpecStatus | "NONE"; compact?: boolean; className?: string }) {
  const meta = SPEC_STATUS_META[status] ?? SPEC_STATUS_META.NONE;
  const Icon = meta.icon;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        meta.className,
        compact && "px-1.5",
        className,
      )}
      title={meta.label}
    >
      <Icon className={cn("size-3", status === "GENERATING" && "animate-spin")} />
      {!compact && meta.label}
    </span>
  );
}

export const IMPL_STATUS_META: Record<ImplStatus, { label: string; className: string; icon: typeof CheckCircle2 }> = {
  RUNNING: { label: "Implementing", className: "text-amber-700 bg-amber-100 dark:bg-amber-950 dark:text-amber-300", icon: Loader2 },
  SUCCEEDED: { label: "Implemented", className: "text-violet-700 bg-violet-100 dark:bg-violet-950 dark:text-violet-300", icon: Hammer },
  ATTENTION: { label: "Needs attention", className: "text-orange-700 bg-orange-100 dark:bg-orange-950 dark:text-orange-300", icon: AlertTriangle },
  FAILED: { label: "Impl. failed", className: "text-red-700 bg-red-100 dark:bg-red-950 dark:text-red-300", icon: AlertCircle },
  CANCELLED: { label: "Impl. cancelled", className: "text-muted-foreground bg-muted", icon: Ban },
};

export function ImplStatusBadge({ status, compact, className }: { status: ImplStatus; compact?: boolean; className?: string }) {
  const meta = IMPL_STATUS_META[status];
  if (!meta) return null;
  const Icon = meta.icon;
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", meta.className, compact && "px-1.5", className)}
      title={meta.label}
    >
      <Icon className={cn("size-3", status === "RUNNING" && "animate-spin")} />
      {!compact && meta.label}
    </span>
  );
}

export function JiraStatusPill({ status, category }: { status: string; category: string }) {
  const cls =
    category === "done"
      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
      : category === "indeterminate"
        ? "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300"
        : "bg-muted text-muted-foreground";
  return <span className={cn("inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide", cls)}>{status}</span>;
}
