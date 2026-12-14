import { createHash } from "node:crypto"
import { PROXY_MAX_BODY_BYTES } from "./lib/upload-limits.mjs"

const backendUrl = process.env.BACKEND_URL ?? "http://127.0.0.1:8137"

/** @type {import('next').NextConfig} */
const nextConfig = {
  devIndicators: false,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  env: {
    BUYER_DRAFT_SCOPE: createHash("sha256").update(process.env.JINBANKUAI_DRAFT_SCOPE ?? backendUrl).digest("hex"),
    BUYER_DRAFT_ENVIRONMENT: process.env.JINBANKUAI_DRAFT_ENVIRONMENT ?? "当前环境",
  },
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${backendUrl}/:path*`,
      },
    ]
  },
  experimental: {
    proxyClientMaxBodySize: PROXY_MAX_BODY_BYTES,
    // AI SQL planning can legitimately exceed Next's 30s development proxy default.
    proxyTimeout: 180_000,
  },
  images: {
    remotePatterns: [
      { protocol: "http", hostname: "192.168.10.229" },
      { protocol: "http", hostname: "127.0.0.1" },
    ],
  },
}

export default nextConfig
