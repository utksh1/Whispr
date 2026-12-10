/** @type {import('next').NextConfig} */
const nextConfig = {
  // Lets the browser test run its own dev server beside a developer's (Next allows one per build dir).
  distDir: process.env.WHISPR_NEXT_DIST_DIR || ".next",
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
