import path from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { NextConfig } from "next";

/** One name for the big engines the service worker keeps across deploys: another package version
 *  or another Alpine image is another name, and the old files go (public/sw.js). */
function engines(): string {
  const { dependencies: d } = JSON.parse(readFileSync(path.join(import.meta.dirname, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  const h = createHash("sha256").update([d["@wllama/wllama"], d["@wllama/wllama-compat"], d.unkernel].join());
  return h.update(readFileSync(path.join(import.meta.dirname, "public/linux/alpine.erofs"))).digest("hex").slice(0, 12);
}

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
  // The service worker's address (src/app/sw-register.tsx).
  env: {
    NEXT_PUBLIC_BUILD: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || Date.now().toString(36),
    NEXT_PUBLIC_ENGINES: engines(),
  },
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
