/** @type {import('next').NextConfig} */
const nextConfig = {
  // Lets the browser test run its own dev server beside a developer's (Next allows one per build dir).
  distDir: process.env.WHISPR_NEXT_DIST_DIR || ".next",
};

export default nextConfig;
