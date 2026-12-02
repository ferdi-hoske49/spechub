"use client";

import { useEffect, useRef, useState } from "react";

export type ClientRunEvent =
  | { type: "run_start"; runId: string; kind: "GENERATE" | "REFINE"; at: string }
  | { type: "status"; message: string; at: string }
  | { type: "text"; delta: string }
  | { type: "thinking" }
  | { type: "tool_start"; id: string; name: string; args: string; at: string }
  | { type: "tool_end"; id: string; name: string; isError: boolean; summary: string }
  | { type: "file"; path: string; action: "added" | "modified" | "deleted" }
  | { type: "validation"; valid: boolean; errors: number; warnings: number }
  | { type: "done"; status: "SUCCEEDED" | "FAILED" | "CANCELLED"; error?: string; at: string };

/** Subscribes to the SSE stream of the agent run for a ticket. */
export function useRunEvents(issueKey: string | null, enabled: boolean, onDone?: (e: Extract<ClientRunEvent, { type: "done" }>) => void) {
  const [events, setEvents] = useState<ClientRunEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    if (!issueKey || !enabled) return;
    const es = new EventSource(`/api/tickets/${encodeURIComponent(issueKey)}/spec/events`);
    let buffer: ClientRunEvent[] = [];
    let replaying = true;
    es.onopen = () => {
      buffer = [];
      replaying = true;
      setConnected(true);
    };
    es.onmessage = (msg) => {
      let e: ClientRunEvent | { type: "ping" } | { type: "replay_end"; active: boolean };
      try {
        e = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (e.type === "ping") return;
      if (e.type === "replay_end") {
        replaying = false;
        setEvents(buffer);
        return;
      }
      if (e.type === "text" && buffer.length && buffer[buffer.length - 1].type === "text") {
        const last = buffer[buffer.length - 1] as Extract<ClientRunEvent, { type: "text" }>;
        buffer = [...buffer.slice(0, -1), { ...last, delta: last.delta + e.delta }];
      } else if (e.type === "thinking" && buffer[buffer.length - 1]?.type === "thinking") {
        return;
      } else {
        buffer = [...buffer, e];
      }
      if (!replaying) {
        setEvents(buffer);
        if (e.type === "done") onDoneRef.current?.(e);
      }
    };
    es.onerror = () => setConnected(false);
    return () => {
      es.close();
      setConnected(false);
    };
  }, [issueKey, enabled]);

  return { events, connected };
}
