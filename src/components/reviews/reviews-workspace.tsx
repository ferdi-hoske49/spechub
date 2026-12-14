"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { GitPullRequest } from "lucide-react";
import { useWorkspace } from "@/components/workspace-provider";
import { fetcher } from "@/lib/client/api";
import { isScmKind } from "@/lib/scm/types";
import { workspaceLabel } from "@/lib/workspaces";
import { useLastProject, writeLastProject } from "@/lib/client/last-project";
import type { ProjectView } from "@/lib/projects";
import type { MergeRequestInbox, MergeRequestListItem } from "@/lib/review/types";
import { MrInbox, mrKeyOf } from "./mr-inbox";
import { MrDetails } from "./mr-details";

const ALL_PROJECTS = "all";
const ALL_REPOS = "any";
const repoKey = (m: { provider: string; repository: string }) => `${m.provider}:${m.repository.toLowerCase()}`;

/** Review stage: my open pull/merge requests (left) and the selected one with its agent reviews (right). URL = state. */
export function ReviewsWorkspace() {
  const { workspace } = useWorkspace();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  // Polling while a review runs is served from the server-side cache; only the reload button asks for fresh lists.
  const inbox = useSWR<MergeRequestInbox>("/api/reviews/merge-requests", fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    refreshInterval: (d) => ([...(d?.authored ?? []), ...(d?.reviewRequested ?? [])].some((m) => m.review?.status === "RUNNING") ? 5000 : 0),
  });

  // The inbox spans every repository the tokens can see. Like Specs/Implement it is scoped to a project (?project=, last used one
  // by default) – or to all projects of the workspace (ALL_PROJECTS) or not at all (ALL_REPOS).
  const projectsQ = useSWR<{ projects: ProjectView[] }>(`/api/projects?workspace=${workspace}`, fetcher, { revalidateOnFocus: false });
  const lastProject = useLastProject();
  const requested = params.get("project") ?? lastProject;
  const projectList = projectsQ.data?.projects;
  const scopeId = requested === ALL_REPOS || projectList?.some((p) => p.id === requested) ? requested! : ALL_PROJECTS;
  const scoped = useMemo(() => {
    const data = inbox.data;
    if (!data || !projectList || scopeId === ALL_REPOS) return { data, hidden: 0 };
    const inScope = scopeId === ALL_PROJECTS ? projectList : projectList.filter((p) => p.id === scopeId);
    const repos = new Set(inScope.flatMap((p) => p.repositories.map((r) => repoKey({ provider: r.provider, repository: r.fullName }))));
    const keep = (list: MergeRequestListItem[]) => list.filter((m) => repos.has(repoKey(m)));
    const authored = keep(data.authored);
    const reviewRequested = keep(data.reviewRequested);
    return {
      data: { ...data, authored, reviewRequested },
      hidden: data.authored.length + data.reviewRequested.length - authored.length - reviewRequested.length,
    };
  }, [inbox.data, projectList, scopeId]);

  const provider = params.get("provider");
  const repo = params.get("repo");
  const number = Number(params.get("number"));
  const selected = isScmKind(provider) && repo && Number.isInteger(number) && number > 0 ? { provider, repository: repo, number } : null;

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

  return (
    <div className="flex min-h-0 flex-1">
      <MrInbox
        data={scoped.data}
        error={inbox.error}
        loading={inbox.isLoading || inbox.isValidating || projectsQ.isLoading}
        scope={{
          value: scopeId,
          options: [
            ...(projectList ?? []).map((p) => ({ value: p.id, label: p.name })),
            { value: ALL_PROJECTS, label: `All ${workspaceLabel(workspace)} projects` },
            { value: ALL_REPOS, label: "All repositories" },
          ],
          onChange: (v) => {
            if (v !== ALL_PROJECTS && v !== ALL_REPOS) writeLastProject(v);
            navigate({ project: v });
          },
          hidden: scoped.hidden,
          editHref: scopeId !== ALL_PROJECTS && scopeId !== ALL_REPOS ? `/settings/projects?id=${encodeURIComponent(scopeId)}` : null,
        }}
        selectedKey={selected ? mrKeyOf(selected) : null}
        onSelect={(m) => navigate({ provider: m.provider, repo: m.repository, number: String(m.number), review: null })}
        onRefresh={() => void inbox.mutate(fetcher<MergeRequestInbox>("/api/reviews/merge-requests?refresh=1"), { revalidate: false })}
      />
      <main className="min-w-0 flex-1">
        {selected ? (
          <MrDetails
            key={mrKeyOf(selected)}
            provider={selected.provider}
            repository={selected.repository}
            number={selected.number}
            reviewId={params.get("review")}
            onSelectReview={(id) => navigate({ review: id })}
            onChanged={() => void inbox.mutate()}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-muted-foreground">
            <GitPullRequest className="size-8" />
            <div>
              <p className="font-medium text-foreground">Select a pull or merge request</p>
              <p className="text-sm">Pick one on the left to see its changes and assign the review agent.</p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
