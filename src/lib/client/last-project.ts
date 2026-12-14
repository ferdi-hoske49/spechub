"use client";

import { useSyncExternalStore } from "react";

const LAST_PROJECT_KEY = "spechub:lastProject";

// Last used project (per browser, shared by Specs, Implement and Reviews) – only a convenience, the URL is the source of truth.
function readLastProject(): string | null {
  try {
    return window.localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function writeLastProject(id: string) {
  try {
    window.localStorage.setItem(LAST_PROJECT_KEY, id);
  } catch {
    /* ignore */
  }
}

const noopSubscribe = () => () => {};

export function useLastProject(): string | null {
  return useSyncExternalStore(noopSubscribe, readLastProject, () => null);
}
