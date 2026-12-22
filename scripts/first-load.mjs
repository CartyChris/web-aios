// What a first visit downloads before the desktop can be used: the scripts and styles the
// prerendered page asks for, sized raw and gzipped (what `next start` sends; Vercel sends brotli,
// which is smaller still). Reads a production build, so run `next build` first.
//
//   node scripts/first-load.mjs [dir]        dir defaults to the repo root
//
// Scripts marked noModule (the old-browser polyfills) are skipped: a browser that can run modules
// never fetches them.
import { readFileSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** @returns null when there is no build, else { scripts, styles, jsRaw, jsGz, cssGz, htmlGz } */
export function firstLoad(root) {
  const page = join(root, ".next/server/app/index.html");
  if (!existsSync(page)) return null;
  const html = readFileSync(page, "utf8");
  const size = (url) => {
    const file = join(root, ".next", url.split("?")[0].replace(/^\/_next\//, ""));
    const buf = readFileSync(file);
    return { url: url.split("?")[0], raw: buf.length, gz: gzipSync(buf, { level: 6 }).length, text: buf.toString("utf8") };
  };
  const scripts = [...html.matchAll(/<script\b([^>]*)>/g)]
    .map((m) => ({ tag: m[1], src: /\bsrc="([^"]+)"/.exec(m[1])?.[1] }))
    .filter((s) => s.src && !/noModule/i.test(s.tag))
    .map((s) => size(s.src));
  const styles = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => size(m[1]));
  const sum = (a, k) => a.reduce((n, x) => n + x[k], 0);
  return { scripts, styles, jsRaw: sum(scripts, "raw"), jsGz: sum(scripts, "gz"), cssRaw: sum(styles, "raw"), cssGz: sum(styles, "gz"), htmlGz: gzipSync(html, { level: 6 }).length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = firstLoad(process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)));
  if (!r) { console.error("No build found: run `npm run build` first."); process.exit(1); }
  console.log(`scripts ${r.scripts.length}: ${r.jsRaw} B raw, ${r.jsGz} B gzip; styles ${r.styles.length}: ${r.cssRaw} B raw, ${r.cssGz} B gzip; html ${r.htmlGz} B gzip`);
  for (const s of [...r.scripts].sort((a, b) => b.raw - a.raw).slice(0, 10)) console.log(String(s.raw).padStart(8), String(s.gz).padStart(7), s.url.replace("/_next/static/chunks/", ""));
}
