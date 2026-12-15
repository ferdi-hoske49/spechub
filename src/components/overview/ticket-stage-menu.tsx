"use client";

import { useState } from "react";
import useSWR from "swr";
import { Check, ChevronDown, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { COLUMN, moveTicketStage } from "@/components/overview/stage-meta";
import { fetcher } from "@/lib/client/api";
import { STAGES, type Stage } from "@/lib/overview/types";

interface TicketStage {
  stage: Stage;
  derivedStage: Stage;
  manual: boolean;
  jiraStatus: string | null;
}

/**
 * Moves a ticket through the pipeline by hand – also for tickets that need no specs or code (ADRs, tasks without repository).
 * Jira follows the stage (In Progress / Review / Done / To Do).
 */
export function TicketStageMenu({
  projectId,
  issueKey,
  label,
  variant = "outline",
  onMoved,
}: {
  projectId: string;
  issueKey: string;
  /** Replaces the current-stage label on the button. */
  label?: string;
  variant?: "outline" | "ghost";
  onMoved?: () => void;
}) {
  const url = `/api/projects/${encodeURIComponent(projectId)}/tickets/${encodeURIComponent(issueKey)}/stage`;
  const { data, mutate } = useSWR<TicketStage>(url, fetcher, { revalidateOnFocus: false });
  const [busy, setBusy] = useState(false);

  const move = async (stage: Stage | "auto") => {
    if (!data) return;
    setBusy(true);
    const ok = await moveTicketStage({ projectId, issueKey, stage, baseStage: data.derivedStage });
    if (ok) {
      await mutate();
      onMoved?.();
    }
    setBusy(false);
  };

  const current = data ? COLUMN[data.stage] : null;
  const CurrentIcon = current?.icon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant} size="sm" disabled={!data || busy} title="Move this ticket to another stage of the pipeline (Jira / the GitHub Project status follows)">
          {busy || !data ? <Loader2 className="animate-spin" /> : CurrentIcon && <CurrentIcon className={current.accent} />}
          {label ?? (current ? `Stage: ${current.label}` : "Stage")}
          <ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel>Move {issueKey} to…</DropdownMenuLabel>
        {STAGES.map((s) => {
          const Icon = COLUMN[s].icon;
          return (
            <DropdownMenuItem key={s} onSelect={() => void move(s)}>
              <Icon className={COLUMN[s].accent} />
              <span className="flex-1">{COLUMN[s].label}</span>
              {data?.stage === s && <Check className="text-muted-foreground" />}
            </DropdownMenuItem>
          );
        })}
        {data?.manual && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void move("auto")}>
              <Undo2 /> Back to automatic ({COLUMN[data.derivedStage].label})
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
