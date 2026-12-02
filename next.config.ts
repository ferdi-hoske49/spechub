import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Native / dynamically-loading server packages must not be bundled.
  serverExternalPackages: [
    "better-sqlite3",
    "@prisma/adapter-better-sqlite3",
    "@mariozechner/pi-ai",
    "@mariozechner/pi-agent-core",
    "@fission-ai/openspec",
  ],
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
