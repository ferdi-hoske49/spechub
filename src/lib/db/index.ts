import "server-only";
import path from "node:path";
import fs from "node:fs";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "@/generated/prisma/client";

function resolveDbUrl(): string {
  const url = process.env.DATABASE_URL ?? "file:./data/spechub.db";
  // Make relative sqlite paths stable (relative to the project root / cwd).
  if (url.startsWith("file:./") || url.startsWith("file:../")) {
    const abs = path.resolve(/*turbopackIgnore: true*/ process.cwd(), url.slice("file:".length));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    return `file:${abs}`;
  }
  return url;
}

const globalForPrisma = globalThis as unknown as { __spechubPrisma?: PrismaClient };

export const db: PrismaClient =
  globalForPrisma.__spechubPrisma ??
  new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: resolveDbUrl() }) });

if (process.env.NODE_ENV !== "production") globalForPrisma.__spechubPrisma = db;
