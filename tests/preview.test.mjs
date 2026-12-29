/**
 * The in-browser project linker.
 *
 * This is what makes "generate a React app" produce something you can look at
 * instead of a folder you have to npm install. The failure mode it guards
 * against is silent: a missing import-map entry does not error, it just leaves
 * a blank white iframe.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPreview } from "../.test-build/preview.js";
import { getTarget, mergeProject } from "../.test-build/scaffold.js";

const f = (path, content) => ({ path, content });
const importMapOf = (html) => JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;

test("a single HTML document previews as itself", () => {
  const html = "<!doctype html><html><body>hi</body></html>";
  const out = buildPreview([f("index.html", html)], "single-html");
  assert.equal(out.html, html);
});

test("a React project is linked, and react-dom is pinned to share one React", () => {
  const out = buildPreview([
    f("index.html", '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>'),
    f("src/main.tsx", 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);'),
    f("src/App.tsx", 'export default function App() { return <h1>hi</h1>; }'),
  ], "vite-react");

  assert.ok(out.html, out.reason);
  const map = importMapOf(out.html);
  // Without ?external=react, esm.sh serves react-dom its own React copy and
  // every hook throws "invalid hook call" in a project that is perfectly fine.
  assert.match(map["react-dom/client"], /external=react/);
  assert.ok(map["react/jsx-runtime"], "Babel's automatic runtime import must be mapped");
  assert.match(out.html, /window\.__ENTRY = "src\/main\.tsx"/);
  assert.ok(out.html.includes('"src/App.tsx"'), "every source file must be shipped into the frame");
});

test("the project's own body markup survives, but its module script does not", () => {
  const out = buildPreview([
    f("index.html", '<!doctype html><html><body><main id="app">placeholder</main><script type="module" src="/src/main.ts"></script></body></html>'),
    f("src/main.ts", 'document.querySelector("#app").textContent = "ready";'),
  ], "vite-vanilla");
  assert.match(out.html, /<main id="app">placeholder<\/main>/);
  assert.ok(!out.html.includes('src="/src/main.ts"'), "the original entry script must be removed — the loader replaces it");
});

test("three.js and its addon path both resolve to the same pinned version", () => {
  const out = buildPreview([
    f("index.html", '<!doctype html><html><body><script type="module" src="/src/main.ts"></script></body></html>'),
    f("src/main.ts", 'import * as THREE from "three";\nimport { OrbitControls } from "three/addons/controls/OrbitControls.js";'),
  ], "three-scene");
  const map = importMapOf(out.html);
  const version = map.three.match(/three@([\d.]+)/)[1];
  assert.ok(map["three/addons/controls/OrbitControls.js"].includes(`three@${version}`), "the addon must not pull a second copy of three");
});

test("an unpinned bare dependency still gets a CDN entry", () => {
  const out = buildPreview([
    f("index.html", '<html><body><script type="module" src="/src/main.ts"></script></body></html>'),
    f("src/main.ts", 'import confetti from "canvas-confetti";'),
  ], "vite-vanilla");
  assert.equal(importMapOf(out.html)["canvas-confetti"], "https://esm.sh/canvas-confetti");
});

test("node: built-ins are never mapped — they would 404 and take the page down", () => {
  const out = buildPreview([
    f("index.html", '<html><body><script type="module" src="/src/main.ts"></script></body></html>'),
    f("src/main.ts", 'import fs from "node:fs";\nimport x from "lodash";'),
  ], "vite-vanilla");
  const map = importMapOf(out.html);
  assert.ok(!("node:fs" in map));
  assert.ok("lodash" in map);
});

test("a Next.js app gets a synthesised entry that mounts its page", () => {
  const out = buildPreview([
    f("app/page.tsx", "export default function Page() { return <div>home</div>; }"),
  ], "next-app");
  assert.ok(out.html, out.reason);
  assert.match(out.html, /window\.__ENTRY = "__preview_entry\.tsx"/);
  assert.ok(out.html.includes("app/page.tsx"), "the synthesised entry must import the real page");
});

test("targets with no browser runtime explain themselves instead of rendering blank", () => {
  for (const [target, pattern] of [["node-api", /Node/], ["python-api", /Python|uvicorn/], ["cli", /command-line/], ["godot", /Godot/], ["unity", /Unity/], ["unreal", /Unreal/]]) {
    const out = buildPreview([f("README.md", "x")], target);
    assert.ok(!out.html, `${target} must not claim a preview`);
    assert.match(out.reason, pattern);
  }
});

test("a project with no source files says so rather than producing an empty frame", () => {
  const out = buildPreview([f("README.md", "nothing here")], "vite-react");
  assert.ok(!out.html);
  assert.match(out.reason, /No source files/);
});

test("the generated document escapes a closing script tag hidden in source", () => {
  // A generated file containing </script> inside a string would otherwise end
  // the loader's own script tag early and break the whole page.
  const out = buildPreview([
    f("index.html", '<html><body><script type="module" src="/src/main.ts"></script></body></html>'),
    f("src/main.ts", 'const evil = "</script><h1>escaped</h1>";'),
  ], "vite-vanilla");
  assert.ok(!out.html.includes('"</script><h1>escaped</h1>"'), "the raw sequence must not survive into the document");
  assert.ok(out.html.includes("<\\/script>"), "it should be escaped, not dropped");
});

/* ── imports that name the project's own files ───────────────────────────── */

const linksOf = (html) => JSON.parse(html.match(/window\.__LINKS = (.*?);<\/script>/s)[1]);
const headCss = (html) => /<style id="__projectcss">([\s\S]*?)<\/style>/.exec(html)[1];
const nextApp = (extra = []) => buildPreview(mergeProject(getTarget("next-app").base("x"), [
  f("app/layout.tsx", 'import "./globals.css";\nexport default function L({children}:{children:React.ReactNode}){return <html><body>{children}</body></html>}'),
  f("app/globals.css", "body{background:rebeccapurple}"),
  f("app/page.tsx", 'import Card from "@/components/Card";\nimport "./page.css";\nexport default function P(){return <Card/>}'),
  f("app/page.css", "b{color:tomato}"),
  f("components/Card.tsx", "export default function Card(){return <b>hi</b>}"),
  ...extra,
]), "next-app").html;

test("an @/ import is the project's own file, not a package on the CDN", () => {
  const html = nextApp();
  assert.equal(importMapOf(html)["@/components/Card"], undefined);
  assert.equal(linksOf(html)["app/page.tsx"]["@/components/Card"], "components/Card.tsx");
});

test("a Next.js app's globals.css is loaded, and a running module's own css is not loaded twice", () => {
  const css = headCss(nextApp([f("app/about/about.css", "i{color:navy}"), f("app/about/page.tsx", 'import "./about.css";')]));
  assert.match(css, /rebeccapurple/);
  assert.doesNotMatch(css, /tomato/, "the loader adds this one when the page loads");
  assert.doesNotMatch(css, /navy/, "another page's css is not global");
});

test("tsconfig paths are followed, comments and all", () => {
  const html = buildPreview([
    f("tsconfig.json", '{\n  // aliases\n  "compilerOptions": { "baseUrl": "./src", "paths": { "@/*": ["./*"], "ui": ["kit/index.ts"], "~lib/*": ["shared/*"], }, /* end */ },\n}'),
    f("src/main.ts", 'import { a } from "@/a";\nimport { b } from "ui";\nimport { c } from "~lib/c";\nimport x from "ui-kit";\nimport { d } from "@/nope";'),
    f("src/a.ts", ""), f("src/kit/index.ts", ""), f("src/shared/c.ts", ""),
  ], "vite-react").html;
  assert.deepEqual(linksOf(html)["src/main.ts"], { "@/a": "src/a.ts", ui: "src/kit/index.ts", "~lib/c": "src/shared/c.ts", "@/nope": null });
  assert.deepEqual(Object.keys(importMapOf(html)), ["ui-kit"], "a missing file is not looked for on the CDN either");
});

test("without a tsconfig, @/ is the source folder", () => {
  const html = buildPreview([f("src/main.ts", 'import "@/a";'), f("src/a.ts", "")], "vite-vanilla").html;
  assert.equal(linksOf(html)["src/main.ts"]["@/a"], "src/a.ts");
});

test("a relative import finds its file the way a bundler does, and cannot leave the project", () => {
  const html = buildPreview([
    f("src/main.ts", 'import "./b/";\nimport "../lib/c.js";\nimport { d } from "../../../etc/d";\nexport * from "./e";\nconst p = import("./e");'),
    f("src/b/index.ts", ""), f("lib/c.ts", ""), f("src/e.jsx", ""), f("etc/d.ts", ""),
  ], "vite-vanilla").html;
  assert.deepEqual(linksOf(html)["src/main.ts"], { "./b/": "src/b/index.ts", "../lib/c.js": "lib/c.ts", "../../../etc/d": null, "./e": "src/e.jsx" });
});

test("files that import each other do not hang the preview", () => {
  assert.ok(buildPreview([f("src/main.ts", 'import "./a";'), f("src/a.ts", 'import "./main";')], "vite-vanilla").html);
});

test("a project whose code mentions <!--, <script and </script> still previews", () => {
  const code = 'const open = "<!--", tag = "<script>", end = "</script>"; document.body.textContent = open + tag + end;';
  const { html } = buildPreview([{ path: "src/main.ts", content: code }, { path: "package.json", content: "{}" }], "vite-ts");
  const data = html.slice(html.indexOf("window.__FILES"), html.indexOf("</script>", html.indexOf("window.__FILES")));
  assert.doesNotMatch(data, /<!--|<script|<\/script/i);
  assert.equal(new Function("window", `${data}; return window.__FILES["src/main.ts"]`)({}), code);
});
