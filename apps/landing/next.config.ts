import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Page 1 of the changelog lives at /changelog. Spec: docs/specs/landing-changelog.md.
  redirects: async () => [{ source: "/changelog/page/1", destination: "/changelog", permanent: true }],
};

export default nextConfig;
