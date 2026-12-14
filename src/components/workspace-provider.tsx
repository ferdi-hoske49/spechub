"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useSWRConfig } from "swr";
import { setApiWorkspace } from "@/lib/client/api";
import { WORKSPACE_COOKIE, type WorkspaceId } from "@/lib/workspaces";

interface WorkspaceContextValue {
  workspace: WorkspaceId;
  setWorkspace: (id: WorkspaceId) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

/** Active workspace (Dev / Sihu). The cookie lets the server render the right one on the first paint. */
export function WorkspaceProvider({ initial, children }: { initial: WorkspaceId; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { mutate } = useSWRConfig();
  const [workspace, setState] = useState<WorkspaceId>(initial);
  setApiWorkspace(workspace);

  const setWorkspace = useCallback(
    (id: WorkspaceId) => {
      if (id === workspace) return;
      document.cookie = `${WORKSPACE_COOKIE}=${id}; path=/; max-age=31536000; samesite=lax`;
      setApiWorkspace(id);
      setState(id);
      void mutate(() => true, undefined); // everything cached belongs to the old workspace (tickets, settings, reviews, …)
      // A selected project / ticket / review belongs to the old workspace – drop it from the URL.
      router.replace(pathname);
    },
    [mutate, pathname, router, workspace],
  );

  const value = useMemo(() => ({ workspace, setWorkspace }), [workspace, setWorkspace]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside <WorkspaceProvider>");
  return ctx;
}
