"use client";

import { useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { MousePointerClick } from "lucide-react";
import { TicketSidebar } from "@/components/ticket-sidebar/ticket-sidebar";
import { TicketDetails } from "@/components/ticket-details/ticket-details";
import { fetcher } from "@/lib/client/api";
import type { BoardTickets } from "@/lib/jira/types";
import type { ChangeSummary } from "@/lib/specs/types";

export function Workspace() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = params.get("issue");

  const tickets = useSWR<BoardTickets>("/api/jira/tickets", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const changes = useSWR<{ changes: ChangeSummary[] }>("/api/changes", fetcher, {
    revalidateOnFocus: false,
    refreshInterval: (d) => (d?.changes.some((c) => c.status === "GENERATING") ? 5000 : 0),
  });

  const select = useCallback(
    (key: string) => {
      const sp = new URLSearchParams(params.toString());
      sp.set("issue", key);
      router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
    },
    [params, pathname, router],
  );

  const refreshChanges = useCallback(() => {
    void changes.mutate();
  }, [changes]);

  return (
    <div className="flex min-h-0 flex-1">
      <TicketSidebar
        data={tickets.data}
        error={tickets.error}
        loading={tickets.isLoading || tickets.isValidating}
        changes={changes.data?.changes ?? []}
        selectedKey={selected}
        onSelect={select}
        onRefresh={() => {
          void tickets.mutate();
          void changes.mutate();
        }}
      />
      <main className="min-w-0 flex-1">
        {selected ? (
          <TicketDetails key={selected} issueKey={selected} onChangesUpdated={refreshChanges} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-muted-foreground">
            <MousePointerClick className="size-8" />
            <div>
              <p className="font-medium text-foreground">Select a ticket</p>
              <p className="text-sm">Pick a Jira ticket on the left to view its details and generate OpenSpec specs.</p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
