/* The response headers this app is served with. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("the deployment lets this page ask for the location, which Weather does, and no framed page", () => {
  const all = JSON.parse(read("vercel.json")).headers.find((h) => h.source === "/(.*)").headers;
  assert.match(all.find((h) => h.key === "Permissions-Policy").value, /geolocation=\(self\)/);
  assert.match(read("src/apps/Weather.tsx"), /navigator\.geolocation/);
});

/* Node 20 cannot load a .ts file; the policy checks are skipped there. */
const opts = { skip: !process.features.typescript };
const config = opts.skip ? null : await import("../next.config.ts");
const HOME = "https://web-aios.vercel.app";

/** Whether a policy lets a directive use an address or a keyword, by the rules for the source kinds in it. */
function allows(policy, directive, what) {
  const sources = Object.fromEntries(policy.split("; ").map((d) => { const [name, ...s] = d.split(" "); return [name, s]; }));
  const list = sources[directive] ?? sources["default-src"];
  return list.some((s) => s === what || (s === "'self'" && what.startsWith(`${HOME}/`)) || (/^[a-z]+:$/.test(s) && what.startsWith(s)));
}

const NEEDED = [
  ["script-src", "'unsafe-inline'", "Next's inline data, the boot script, previews"],
  ["script-src", "'unsafe-eval'", "agent tools, Babel, WebAssembly for wllama, unkernel and deflate"],
  ["script-src", `${HOME}/_next/static/chunks/main.js`, "the app"],
  ["script-src", "blob:null/1", "a preview's linked modules"],
  ["script-src", "https://esm.sh/react@19.2.0", "a preview's import map"],
  ["script-src", "https://cdn.jsdelivr.net/npm/@babel/standalone@7.28.4/babel.min.js", "previews"],
  ["style-src", "'unsafe-inline'", "style attributes, ThreeUI, generated apps"],
  ["style-src", "https://fonts.googleapis.com/css2", "generated apps"],
  ["img-src", "data:image/png;base64,AA", "files"], ["img-src", "blob:https://x/1", "saved art"],
  ["img-src", "https://i.ytimg.com/vi/x/hqdefault.jpg", "video thumbnails"], ["img-src", "http://192.168.1.5/w.jpg", "a wallpaper on the person's network"],
  ["media-src", "blob:https://x/1", "Media"], ["media-src", "https://cdn.example/v.mp4", "generated video"],
  ["font-src", "data:font/woff2;base64,AA", "ThreeUI"], ["font-src", "https://fonts.gstatic.com/x.woff2", "generated apps"],
  ["connect-src", `${HOME}/api/chat`, "the relays"], ["connect-src", "https://api.open-meteo.com/v1/forecast", "Weather"],
  ["connect-src", "http://127.0.0.1:8787/health", "the bridge"], ["connect-src", "ws://127.0.0.1:8787/wisp/t/", "Linux networking"],
  ["connect-src", "http://localhost:11434/v1", "Ollama"], ["connect-src", "wss://relay.example/", "generated apps"],
  ["frame-src", `${HOME}/api/web/abcdefgh1/https/example.com/`, "Web mode"], ["frame-src", "https://www.youtube-nocookie.com/embed/x", "YouTube"],
  ["frame-src", "https://player.vimeo.com/video/1", "Vimeo"], ["frame-src", "https://api.steel.dev/v1/sessions/x/player", "Steel's live view"], ["frame-src", "blob:https://x/1", "previews"],
  ["worker-src", `${HOME}/_next/static/media/_chess.worker.js`, "Chess"], ["worker-src", "blob:https://x/1", "IDE, agent tools, wllama, unkernel"], ["worker-src", "data:text/javascript,1", "generated apps"],
  ["manifest-src", `${HOME}/manifest.webmanifest`, "the installed app"],
  ["base-uri", "https://news.example/a", "a page read through the bridge"],
];

test("the page's policy still allows everything the desktop and generated apps use", opts, () => {
  for (const [directive, what, why] of NEEDED) assert.ok(allows(config.PAGE_CSP, directive, what), `${directive} ${what}: ${why}`);
});

test("the policy refuses plugins and other sites' frames, and says each directive once", opts, () => {
  assert.equal(allows(config.PAGE_CSP, "object-src", "https://x.example/a.swf"), false);
  assert.equal(allows(config.PAGE_CSP, "frame-ancestors", "https://evil.example/"), false);
  const names = config.PAGE_CSP.split("; ").map((d) => d.split(" ")[0]);
  assert.equal(new Set(names).size, names.length);
});

test("the policy is on the desktop and /vm, which keeps its isolation, and nowhere else", opts, async () => {
  const rules = await config.default.headers();
  const withPolicy = rules.filter((r) => r.headers.some((h) => h.value === config.PAGE_CSP));
  assert.deepEqual(withPolicy.map((r) => r.source), ["/", "/vm"]);
  for (const r of withPolicy) assert.ok(r.headers.some((h) => h.key === "X-Frame-Options" && h.value === "SAMEORIGIN"));
  assert.ok(rules.some((r) => r.source === "/vm" && r.headers.some((h) => h.key === "Cross-Origin-Embedder-Policy")));
  assert.ok(!rules.some((r) => r.source.includes("api") || r.source === "/:path*"));
});
