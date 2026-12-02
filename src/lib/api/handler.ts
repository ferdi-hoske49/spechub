import "server-only";
import { AppError, errorMessage } from "@/lib/errors";

/** Wraps a route handler and converts thrown errors to JSON responses. */
export function json<TArgs extends unknown[]>(fn: (...args: TArgs) => Promise<unknown>) {
  return async (...args: TArgs): Promise<Response> => {
    try {
      const result = await fn(...args);
      if (result instanceof Response) return result;
      return Response.json(result ?? { ok: true });
    } catch (err) {
      if (err instanceof AppError) {
        return Response.json({ error: err.message, code: err.code }, { status: err.status });
      }
      console.error("[spechub] unhandled error", err);
      return Response.json({ error: errorMessage(err) }, { status: 500 });
    }
  };
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}
