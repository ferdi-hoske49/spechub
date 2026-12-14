import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Native / dynamically-loading server packages must not be bundled.
  serverExternalPackages: [
    "better-sqlite3",
    "@prisma/adapter-better-sqlite3",
    "@mariozechner/pi-ai",
    "@mariozechner/pi-agent-core",
    "@anthropic-ai/claude-agent-sdk",
    "@fission-ai/openspec",
  ],
  // Projects moved into the settings.
  async redirects() {
    return [{ source: "/projects", destination: "/settings/projects", permanent: true }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
