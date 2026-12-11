/** @type {import('next').NextConfig} */
const nextConfig = {
  // Lets the browser test run its own dev server beside a developer's (Next allows one per build dir).
  distDir: process.env.WHISPR_NEXT_DIST_DIR || ".next",
  // React <ViewTransition> for route changes (stable React channel; browsers without support just swap).
  experimental: { viewTransition: true },
  // WHISPR_API_PROXY (build time): serve the API's /v1 and /auth through this site, so the browser sees one
  // origin. Used when the API runs as a separate serverless project (deploy/README.md, "API on Vercel").
  async rewrites() {
    const target = process.env.WHISPR_API_PROXY?.replace(/\/$/, "");
    if (!target) return [];
    return { beforeFiles: [
      { source: "/v1/:path*", destination: `${target}/v1/:path*` },
      { source: "/auth/:path*", destination: `${target}/auth/:path*` },
    ] };
  },
  // The service worker must never be served stale, and may only load same-origin code.
  async headers() {
    return [{
      source: "/sw.js",
      headers: [
        { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
      ],
    }];
  },
};

export default nextConfig;
