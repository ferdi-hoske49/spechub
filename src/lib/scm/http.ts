import "server-only";
import http from "node:http";
import https from "node:https";

/**
 * Minimal HTTP client on node:http(s) that returns a standard `Response`.
 *
 * Why not `fetch`: Node's fetch (undici) always sends browser "Sec-Fetch-*" headers (Sec-Fetch-Mode: cors)
 * and does not allow overriding them. GitLab treats such requests as cross-site browser requests and answers
 * repository archive downloads with "406 Not Acceptable". Redirects are not followed (like redirect: "manual").
 */
export function nodeRequest(
  url: URL,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number },
): Promise<Response> {
  const lib = url.protocol === "http:" ? http : https;
  const method = init.method ?? "GET";
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { method, headers: { "User-Agent": "spechub-poc", ...init.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
          else if (v !== undefined) headers.set(k, String(v));
        }
        const noBody = method === "HEAD" || [101, 103, 204, 205, 304].includes(status);
        resolve(new Response(noBody ? null : Buffer.concat(chunks), { status, statusText: res.statusMessage, headers }));
      });
    });
    req.setTimeout(init.timeoutMs ?? 120_000, () => req.destroy(new Error(`timeout after ${(init.timeoutMs ?? 120_000) / 1000}s`)));
    req.on("error", reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}
