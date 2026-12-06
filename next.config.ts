import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Rendering and bundling libraries must stay out of the Next.js server bundle.
  serverExternalPackages: ["@remotion/bundler", "@remotion/renderer", "esbuild"],
  experimental: {
    serverActions: { bodySizeLimit: "2mb" },
  },
};

export default nextConfig;
