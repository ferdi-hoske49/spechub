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

const globalForPrisma = globalThis as unknown as { __spechubPrisma?: { $disconnect(): Promise<void> } };

// The dev cache survives hot reloads. After `prisma generate` the reloaded module brings a new PrismaClient class,
// and a client built from the old one would reject the new fields ("Unknown argument …"), so it is replaced.
const cached = globalForPrisma.__spechubPrisma;
if (cached && !(cached instanceof PrismaClient)) void cached.$disconnect().catch(() => {});

export const db: PrismaClient =
  cached instanceof PrismaClient ? cached : new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: resolveDbUrl() }) });

if (process.env.NODE_ENV !== "production") globalForPrisma.__spechubPrisma = db;
