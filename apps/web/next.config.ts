import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  transpilePackages: [
    "@featherlog/core",
    "@featherlog/db",
    "@featherlog/markdown",
    "@featherlog/widget",
  ],
  serverExternalPackages: ["sharp", "pg-boss", "postgres", "@electric-sql/pglite"],
  poweredByHeader: false,
  typedRoutes: false,
  images: { unoptimized: true },
  experimental: {
    // The proxy (src/proxy.ts) runs on every request and only forwards the first N bytes of a
    // body (10 MB by default). Uploads (`POST /api/v1/uploads`, UPLOAD_MAX_MB ≤ 100) need more.
    proxyClientMaxBodySize: "101mb",
  },
  async headers() {
    return [
      {
        source: "/widget.js",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        source: "/widget/:file*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
        ],
      },
      // Dashboard, auth and OAuth consent pages must never be framed (clickjacking).
      ...[
        "/app/:path*",
        "/login",
        "/signup",
        "/verify",
        "/forgot-password",
        "/reset-password",
        "/invite/:path*",
        "/oauth/:path*",
      ].map((source) => ({
        source,
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      })),
    ];
  },
};

export default withNextIntl(nextConfig);
