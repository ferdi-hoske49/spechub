"use client";

import { useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { toast } from "sonner";
import { FolderKanban, MousePointerClick } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TicketSidebar } from "@/components/ticket-sidebar/ticket-sidebar";
import { TicketDetails } from "@/components/ticket-details/ticket-details";
import { useWorkspace } from "@/components/workspace-provider";
import { api, fetcher } from "@/lib/client/api";
import type { BoardTickets } from "@/lib/jira/types";
import type { ChangeSummary } from "@/lib/specs/types";
import type { ProjectView } from "@/lib/projects";
import { workspaceLabel } from "@/lib/workspaces";
import { useLastProject, writeLastProject } from "@/lib/client/last-project";

export type TicketStage = "specs" | "implement";

/** Ticket list + details of one pipeline stage: Specs (write the specs) or Implement (build them). */
export function Workspace({ stage }: { stage: TicketStage }) {
  const { workspace } = useWorkspace();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const lastProject = useLastProject();

  const projectsQ = useSWR<{ projects: ProjectView[] }>(`/api/projects?workspace=${workspace}`, fetcher, { revalidateOnFocus: false });
  const projects = projectsQ.data?.projects;
  const requested = params.get("project") ?? lastProject;
  const project = projects ? (projects.find((p) => p.id === requested) ?? projects[0] ?? null) : undefined;
  const selected = params.get("issue");

  const base = project ? `/api/projects/${encodeURIComponent(project.id)}` : null;
  const tickets = useSWR<BoardTickets>(base ? `${base}/tickets?mine=${project!.onlyMyTickets ? 1 : 0}` : null, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const changes = useSWR<{ changes: ChangeSummary[] }>(base ? `${base}/changes` : null, fetcher, {
    revalidateOnFocus: false,
    refreshInterval: (d) => (d?.changes.some((c) => c.status === "GENERATING") ? 5000 : 0),
  });

  const navigate = useCallback(
    (patch: Record<string, string | null>) => {
      const sp = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) sp.delete(k);
        else sp.set(k, v);
      }
      router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
    },
    [params, pathname, router],
  );

  const selectIssue = useCallback(
    (key: string) => {
      if (project) writeLastProject(project.id);
      navigate({ project: project?.id ?? null, issue: key });
    },
    [navigate, project],
  );

  const selectProject = (id: string) => {
    writeLastProject(id);
    navigate({ project: id, issue: null });
  };

  const setOnlyMine = async (onlyMyTickets: boolean) => {
    if (!project || !projects) return;
    const optimistic = { projects: projects.map((p) => (p.id === project.id ? { ...p, onlyMyTickets } : p)) };
    try {
      await projectsQ.mutate(
        async () => {
          await api(`/api/projects/${project.id}`, { method: "PUT", json: { onlyMyTickets } });
          return optimistic;
        },
        { optimisticData: optimistic, rollbackOnError: true, revalidate: false },
      );
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const refreshChanges = useCallback(() => {
    void changes.mutate();
  }, [changes]);

  if (project === undefined) {
    return (
      <div className="flex min-h-0 flex-1">
        <div className="w-[360px] space-y-2 border-r p-3">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      </div>
    );
  }

  if (project === null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <FolderKanban className="size-8 text-muted-foreground" />
        <div>
          <p className="font-medium">No project in the {workspaceLabel(workspace)} workspace yet</p>
          <p className="text-sm text-muted-foreground">Create a project with a Jira board or a GitHub Project and one or more GitHub or GitLab repositories.</p>
        </div>
        <Button asChild>
          <Link href="/settings/projects?id=new">Create project</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1">
      <TicketSidebar
        stage={stage}
        projects={projects ?? []}
        project={project}
        onSelectProject={selectProject}
        onOnlyMineChange={(v) => void setOnlyMine(v)}
        data={tickets.data}
        error={tickets.error}
        loading={tickets.isLoading || tickets.isValidating}
        changes={changes.data?.changes ?? []}
        selectedKey={selected}
        onSelect={selectIssue}
        onRefresh={() => {
          void tickets.mutate();
          void changes.mutate();
        }}
      />
      <main className="min-w-0 flex-1">
        {selected ? (
          <TicketDetails key={`${project.id}:${selected}`} stage={stage} project={project} issueKey={selected} onChangesUpdated={refreshChanges} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-muted-foreground">
            <MousePointerClick className="size-8" />
            <div>
              <p className="font-medium text-foreground">Select a ticket</p>
              <p className="text-sm">
                {stage === "specs"
                  ? "Pick a ticket on the left to view its details and generate OpenSpec specs."
                  : "Pick a ticket with published specs on the left to let Claude Code implement it."}
              </p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
