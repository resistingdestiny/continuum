import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:8790";

const nextConfig: NextConfig = {
  transpilePackages: ["@continuum/shared", "@continuum/recovery"],
  // The demo route answers only after the paid request settles and the job exists, which
  // can pass Next's 30 s default for proxied requests. Stay above the API's own 5 minute
  // route deadline so its answer (202 or 503) always reaches the browser.
  experimental: { proxyTimeout: 320_000 },
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${API_ORIGIN}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
