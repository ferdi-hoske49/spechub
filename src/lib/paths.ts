import "server-only";
import path from "node:path";

/** Root directory for runtime data (sqlite db, secret key, repo snapshots, validation sandboxes). */
export function dataDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), process.env.SPECHUB_DATA_DIR ?? "data");
}

export function repoCacheDir(): string {
  return path.join(dataDir(), "repos");
}

export function sandboxDir(): string {
  return path.join(dataDir(), "sandboxes");
}
