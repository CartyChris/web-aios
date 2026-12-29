import path from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { NextConfig } from "next";

const root = path.resolve(import.meta.dirname);

/** One name for the big engines the service worker keeps across deploys: another package version
 *  or another Alpine image is another name, and the old files go (public/sw.js). */
function engines(): string {
  const { dependencies: d } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  const h = createHash("sha256").update([d["@wllama/wllama"], d["@wllama/wllama-compat"], d.unkernel].join());
  return h.update(readFileSync(path.join(root, "public/linux/alpine.erofs"))).digest("hex").slice(0, 12);
}

/** What the desktop page may load. A srcdoc frame and a blob worker inherit it, and generated apps
 *  run in those, so it has to allow what they use. What it adds today is that no other site can
 *  frame the desktop and that no plugin content runs; a strict script-src has to wait until
 *  previews have a page of their own. http: matters only to a copy run on http://localhost,
 *  because an https page refuses it anyway. Not for /api/web, which has a policy of its own. */
export const PAGE_CSP = [
  // The manifest, and anything not named below.
  "default-src 'self'",
  // Inline: Next's own data, the boot script (layout.tsx), previews. Eval: agent tools in a worker
  // (lib/dsh/runtime.ts), Babel in previews, and WebAssembly (wllama, unkernel, deflate). blob: and
  // https: are a preview's linked modules, its import map to esm.sh, and any CDN an app names.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: http: https:",
  // style="" everywhere, and stylesheets of generated apps and of pages read through the bridge.
  "style-src 'self' 'unsafe-inline' http: https:",
  // Files and saved art (data:, blob:), video thumbnails, provider pictures, a wallpaper's address.
  "img-src 'self' data: blob: http: https:",
  "media-src 'self' data: blob: http: https:",
  "font-src 'self' data: http: https:",
  // Public APIs, a model address the person set (http://localhost:11434), the bridge on 127.0.0.1
  // over http and, for Linux networking, over ws.
  "connect-src 'self' data: blob: http: https: ws: wss:",
  // The Browser opens any address: Web mode, YouTube and Vimeo players, Steel's live view.
  "frame-src 'self' data: blob: http: https:",
  // Chess (a file), the IDE, agent tools, wllama and unkernel (blob:), generated apps (data:).
  "worker-src 'self' data: blob:",
  "object-src 'none'",
  // A page read through the bridge gets a <base> with its real address (lib/computer-page.ts).
  "base-uri 'self' http: https:",
  "frame-ancestors 'self'",
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The desktop shell is a single client-rendered surface; keep the server
  // bundle lean and let every app chunk load on demand.
  // Pin the workspace root: without this, Turbopack walks up to the home
  // directory looking for a lockfile and infers the wrong project.
  turbopack: { root },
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
      ...["/", "/vm"].map((source) => ({
        source,
        headers: [
          { key: "Content-Security-Policy", value: PAGE_CSP },
          // For browsers that do not know frame-ancestors.
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      })),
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
