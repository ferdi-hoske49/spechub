import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/paths";

/**
 * AES-256-GCM encryption for credentials at rest.
 * Key source: SPECHUB_SECRET_KEY (32 bytes, base64 or hex). If it is not set,
 * a key is generated once and stored in <dataDir>/secret.key (mode 0600).
 */
let cachedKey: Buffer | null = null;

function loadKey(): Buffer {
  if (cachedKey) return cachedKey;
  const fromEnv = process.env.SPECHUB_SECRET_KEY?.trim();
  if (fromEnv) {
    const buf = /^[0-9a-f]{64}$/i.test(fromEnv) ? Buffer.from(fromEnv, "hex") : Buffer.from(fromEnv, "base64");
    if (buf.length !== 32) throw new Error("SPECHUB_SECRET_KEY must decode to exactly 32 bytes (base64 or hex).");
    cachedKey = buf;
    return buf;
  }
  const keyFile = path.join(dataDir(), "secret.key");
  if (fs.existsSync(keyFile)) {
    cachedKey = Buffer.from(fs.readFileSync(keyFile, "utf8").trim(), "base64");
  } else {
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    cachedKey = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, cachedKey.toString("base64"), { mode: 0o600 });
  }
  return cachedKey;
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", loadKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

export function decrypt(payload: string | null | undefined): string | null {
  if (!payload) return null;
  const [version, ivB64, tagB64, dataB64] = payload.split(":");
  if (version !== "v1" || !ivB64 || !tagB64 || dataB64 === undefined) throw new Error("Unsupported secret format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", loadKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}
