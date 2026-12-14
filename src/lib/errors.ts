export class AppError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code?: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export class ConfigError extends AppError {
  constructor(message: string) {
    super(message, 412, "NOT_CONFIGURED");
    this.name = "ConfigError";
  }
}

/** The provider throttled us (GitHub primary/secondary rate limit, GitLab 429). `retryAt` = earliest sensible retry. */
export class RateLimitError extends AppError {
  constructor(
    message: string,
    public retryAt: Date,
  ) {
    super(message, 429, "RATE_LIMITED");
    this.name = "RateLimitError";
  }
}

/** Retry time from Retry-After (seconds) or a rate-limit reset header (epoch seconds); default: in one minute. */
export function retryAtFrom(headers: { get(name: string): string | null | undefined } | undefined, fallbackMs = 60_000): Date {
  const after = Number(headers?.get("retry-after"));
  if (after > 0) return new Date(Date.now() + after * 1000);
  const reset = Number(headers?.get("x-ratelimit-reset") ?? headers?.get("ratelimit-reset"));
  if (reset > 0 && reset * 1000 > Date.now()) return new Date(reset * 1000 + 1000);
  return new Date(Date.now() + fallbackMs);
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
