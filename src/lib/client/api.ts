"use client";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

let activeWorkspace: string | null = null;

/** Set by the WorkspaceProvider: every API call carries the workspace it was made in (settings and connections are per workspace). */
export function setApiWorkspace(id: string) {
  activeWorkspace = id;
}

function withWorkspace(url: string): string {
  if (!activeWorkspace || !url.startsWith("/api/") || /[?&]workspace=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}workspace=${activeWorkspace}`;
}

export async function api<T = unknown>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(withWorkspace(url), {
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    cache: "no-store",
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const d = data as { error?: string; code?: string } | null;
    throw new ApiError(d?.error || `${res.status} ${res.statusText}`, res.status, d?.code);
  }
  return data as T;
}

export const fetcher = <T,>(url: string) => api<T>(url);
