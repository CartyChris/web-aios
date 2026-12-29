import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The desktop shell is a single client-rendered surface; keep the server
  // bundle lean and let every app chunk load on demand.
  // Pin the workspace root: without this, Turbopack walks up to the home
  // directory looking for a lockfile and infers the wrong project.
  turbopack: { root: path.resolve(import.meta.dirname) },
  experimental: { optimizePackageImports: ["lucide-react"] },
  // No page here uses next/image, so the image optimizer is a public endpoint that fetches and
  // decodes files for nobody. Its advisories (request forgery, code execution through SVG) are why
  // it is off rather than only patched.
  images: { unoptimized: true },
  // Full-speed Linux (/vm) runs the kernel in a worker on several CPUs, which needs
  // shared memory, which needs this page cross-origin isolated. Only this page: the
  // desktop embeds third-party frames that isolation would block.
  async headers() {
    return [
      {
        source: "/vm",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
        ],
      },
      // Chris's own HTML apps. The desktop reads them as text and frames them with no origin;
      // opened by address instead, they get the same treatment and never see saved keys.
      {
        source: "/ported/:path*",
        headers: [{ key: "Content-Security-Policy", value: "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock" }],
      },
    ];
  },
};

export default nextConfig;
