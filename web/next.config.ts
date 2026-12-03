import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The e2e test (e2e/run.sh) builds a copy pointed at a local fork; keep it out of .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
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
