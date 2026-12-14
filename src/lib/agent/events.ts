import "server-only";

/** Events streamed to the browser via SSE while an agent run is active. */
export type RunEvent =
  | { type: "run_start"; runId: string; kind: "GENERATE" | "REFINE" | "IMPLEMENT" | "REVIEW"; at: string }
  | { type: "status"; message: string; at: string }
  | { type: "text"; delta: string }
  | { type: "thinking" }
  | { type: "tool_start"; id: string; name: string; args: string; at: string }
  | { type: "tool_end"; id: string; name: string; isError: boolean; summary: string }
  | { type: "file"; path: string; action: "added" | "modified" | "deleted" }
  | { type: "validation"; valid: boolean; errors: number; warnings: number }
  | {
      type: "check";
      id: string;
      repository: string;
      name: string;
      command: string;
      /** setup = dependency installation · baseline = before the change · gate = SpecHub's verification */
      stage: "setup" | "baseline" | "gate" | "agent";
      phase: "start" | "end";
      ok?: boolean;
      exitCode?: number | null;
      durationMs?: number;
      at: string;
    }
  | { type: "done"; status: "SUCCEEDED" | "FAILED" | "CANCELLED"; error?: string; at: string };

type Listener = (e: RunEvent) => void;

interface ActiveRun {
  runId: string;
  specChangeId: string;
  events: RunEvent[];
  listeners: Set<Listener>;
  finished: boolean;
  abort: () => void;
}

/** In-process registry (single long-lived Node process – no queue needed for the PoC). */
class RunRegistry {
  private runs = new Map<string, ActiveRun>(); // key: specChangeId (latest run)

  start(specChangeId: string, runId: string, abort: () => void): ActiveRun {
    const existing = this.runs.get(specChangeId);
    if (existing && !existing.finished) throw new Error("An agent run is already in progress for this ticket.");
    const run: ActiveRun = { runId, specChangeId, events: [], listeners: existing?.listeners ?? new Set(), finished: false, abort };
    this.runs.set(specChangeId, run);
    return run;
  }

  emit(specChangeId: string, event: RunEvent) {
    const run = this.runs.get(specChangeId);
    if (!run) return;
    // Collapse consecutive text deltas into one buffered event to keep replay compact.
    const last = run.events[run.events.length - 1];
    if (event.type === "text" && last?.type === "text") last.delta += event.delta;
    else if (event.type === "thinking" && last?.type === "thinking") {
      /* skip duplicate */
    } else run.events.push(event.type === "text" ? { ...event } : event);
    if (run.events.length > 2000) run.events.splice(0, run.events.length - 2000);
    for (const l of run.listeners) {
      try {
        l(event);
      } catch {
        /* ignore */
      }
    }
    if (event.type === "done") run.finished = true;
  }

  isActive(specChangeId: string): boolean {
    const run = this.runs.get(specChangeId);
    return !!run && !run.finished;
  }

  get(specChangeId: string): ActiveRun | undefined {
    return this.runs.get(specChangeId);
  }

  abort(specChangeId: string): boolean {
    const run = this.runs.get(specChangeId);
    if (!run || run.finished) return false;
    run.abort();
    return true;
  }

  subscribe(specChangeId: string, listener: Listener): { replay: RunEvent[]; unsubscribe: () => void } {
    let run = this.runs.get(specChangeId);
    if (!run) {
      run = { runId: "", specChangeId, events: [], listeners: new Set(), finished: true, abort: () => {} };
      this.runs.set(specChangeId, run);
    }
    const r = run;
    r.listeners.add(listener);
    return { replay: [...r.events], unsubscribe: () => r.listeners.delete(listener) };
  }
}

const g = globalThis as unknown as { __spechubRuns?: RunRegistry };
export const runRegistry: RunRegistry = g.__spechubRuns ?? (g.__spechubRuns = new RunRegistry());
