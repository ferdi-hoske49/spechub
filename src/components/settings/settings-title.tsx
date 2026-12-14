"use client";

import { useWorkspace } from "@/components/workspace-provider";
import { workspaceLabel } from "@/lib/workspaces";

export function SettingsTitle() {
  const { workspace } = useWorkspace();
  return (
    <div className="space-y-1">
      <h1 className="text-2xl font-semibold tracking-tight">Settings · {workspaceLabel(workspace)}</h1>
      <p className="text-sm text-muted-foreground">
        Every workspace has its own connections (Jira, GitHub / GitLab, LLM, Claude) and its own projects. Switch the workspace at the top right to configure the other one.
      </p>
    </div>
  );
}
