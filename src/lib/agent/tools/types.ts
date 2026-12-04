import type { z } from "zod";

/** Result of a tool call, independent of the agent engine. */
export interface ToolOutput {
  /** Text returned to the model. */
  text: string;
  /** Structured metadata (not sent to the model; used for logging/UI). */
  details?: Record<string, unknown>;
}

/**
 * Engine-neutral tool definition. Parameters are a zod object shape so that every engine can
 * derive what it needs (JSON Schema for pi, the zod shape itself for the Claude Agent SDK).
 */
export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  label: string;
  description: string;
  shape: S;
  /** Mutating tools run one at a time; all others are treated as read-only and may run in parallel. */
  sequential?: boolean;
  execute: (params: z.infer<z.ZodObject<S>>, signal?: AbortSignal) => Promise<ToolOutput>;
}
