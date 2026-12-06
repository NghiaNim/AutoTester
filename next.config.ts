import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // proxy.ts runs on every request, and Next buffers a proxied body only up to this size (default 10 MB, silently
    // cut off past it). Course files may be up to 50 MB (lib/app/course-files.ts), plus the multipart framing.
    proxyClientMaxBodySize: "52mb",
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
