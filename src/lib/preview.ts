import type { ProjectFile } from "./scaffold";

/* ────────────────────────────────────────────────────────────────────────────
   Live preview for real, multi-file projects.

   A single HTML file previews itself. Everything else — React, TypeScript,
   three.js, a canvas game — normally needs `npm install && npm run dev` before
   you can see a single pixel, which makes "generate a project" feel like
   filing paperwork rather than building something.

   So this bundles in the browser. Inside a sandboxed iframe it:

     1. transpiles every source file with Babel (TypeScript + JSX),
     2. resolves each file's relative imports depth-first and turns each
        transpiled module into a blob URL, rewriting its import specifiers to
        point at the blob URLs of its dependencies,
     3. maps bare specifiers — react, three, zustand — through an import map
        to a CDN,
     4. imports the entry module.

   Depth-first matters: a blob URL's contents are fixed the moment it is
   created, so a module can only be built once every module it imports already
   has a URL. That is the whole reason this is a recursive linker and not a
   loop.

   The generated document is entirely self-contained — it is also exactly what
   gets stored when you install a project as an app, so an app you built runs
   from the desktop with no build step and no server.
   ──────────────────────────────────────────────────────────────────────────── */

export interface PreviewResult {
  /** A full HTML document for an iframe's srcDoc, when one can be made. */
  html?: string;
  /** Why not, when it cannot. Shown to the user verbatim. */
  reason?: string;
  /** What the preview is actually doing, so nobody mistakes it for the real thing. */
  note?: string;
  /** The document links the project itself, and posts "ready" or "error" when it has. */
  linked?: boolean;
}

/** Bare specifiers get pinned versions where a mismatch would actually break.
 *
 *  `?external=` is load-bearing on the React ones: without it esm.sh serves
 *  react-dom its own copy of React, two renderers fight over one tree, and you
 *  get "invalid hook call" on a project that is perfectly correct. */
const PINS: Record<string, string> = {
  react: "https://esm.sh/react@19.2.0",
  "react/jsx-runtime": "https://esm.sh/react@19.2.0/jsx-runtime",
  "react/jsx-dev-runtime": "https://esm.sh/react@19.2.0/jsx-dev-runtime",
  "react-dom": "https://esm.sh/react-dom@19.2.0?external=react",
  "react-dom/client": "https://esm.sh/react-dom@19.2.0/client?external=react",
  three: "https://esm.sh/three@0.180.0",
  "three/examples/jsm/controls/OrbitControls.js": "https://esm.sh/three@0.180.0/examples/jsm/controls/OrbitControls.js",
  "three/addons/controls/OrbitControls.js": "https://esm.sh/three@0.180.0/examples/jsm/controls/OrbitControls.js",
  "@react-three/fiber": "https://esm.sh/@react-three/fiber@9?external=react,react-dom,three",
  "@react-three/drei": "https://esm.sh/@react-three/drei@10?external=react,react-dom,three,@react-three/fiber",
  zustand: "https://esm.sh/zustand@5?external=react",
};

const SOURCE_RE = /\.(tsx?|jsx?|mjs)$/;
const ENTRY_CANDIDATES = [
  "src/main.tsx", "src/main.ts", "src/main.jsx", "src/main.js",
  "src/index.tsx", "src/index.ts", "src/index.jsx", "src/index.js",
  "client/src/main.tsx", "client/src/main.ts",
  "main.ts", "main.js", "index.ts", "index.js",
];

/** Every module a file asks for, as written. The loader looks for the same shapes. */
const SPEC_RE = /(?:from\s*|import\s*|import\(\s*)(["'])([^"'\n]+)\1/g;

/** A tsconfig is JSON with comments and trailing commas. Strings are matched first, because the
 *  usual alias, "@/*", holds what looks like the start of a comment. */
function parseLoose(text: string): unknown {
  const keep = (re: RegExp) => (s: string) => s.replace(re, (m) => (m[0] === '"' ? m : ""));
  const clean = keep(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g)(keep(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g)(text));
  try { return JSON.parse(clean); } catch { return null; }
}

const dirOf = (path: string) => path.split("/").slice(0, -1).join("/");
/** Follow a relative path from a folder. null when it leaves the project. */
function join(dir: string, rel: string): string | null {
  const out = dir ? dir.split("/") : [];
  for (const p of rel.split("/")) {
    if (p === "..") { if (!out.length) return null; out.pop(); }
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/");
}

interface Alias { before: string; after: string; exact: boolean; targets: string[] }

/** The project's own import aliases, from the first tsconfig that declares any. Without one,
 *  "@/" still means the source folder: no package can have that name. */
function aliasesOf(files: ProjectFile[]): Alias[] {
  const configs = files.filter((f) => /(^|\/)(tsconfig|jsconfig)([\w.-]*)\.json$/.test(f.path)).sort((a, b) => a.path.length - b.path.length);
  for (const f of configs) {
    const o = (parseLoose(f.content) as { compilerOptions?: { baseUrl?: unknown; paths?: unknown } } | null)?.compilerOptions;
    if (!o?.paths || typeof o.paths !== "object") continue;
    const base = join(dirOf(f.path), typeof o.baseUrl === "string" ? o.baseUrl : ".") ?? "";
    const found = Object.entries(o.paths as Record<string, unknown>).flatMap(([key, to]) => {
      const star = key.indexOf("*");
      const targets = (Array.isArray(to) ? to : []).filter((t): t is string => typeof t === "string").flatMap((t) => { const at = join(base, t); return at === null ? [] : [at]; });
      // "*" alone would claim every package.
      if (!targets.length || key === "*") return [];
      return [{ before: star < 0 ? key : key.slice(0, star), after: star < 0 ? "" : key.slice(star + 1), exact: star < 0, targets }];
    });
    if (found.length) return found.sort((a, b) => b.before.length - a.before.length);
  }
  return [{ before: "@/", after: "", exact: false, targets: ["src/*", "*", "client/src/*"] }];
}

const EXTENSIONS = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];

type Links = Record<string, Record<string, string | null>>;

/** What every import in the project points to: a file of its own, or null when it should be one
 *  and is missing. A package is not listed. */
function linkProject(files: ProjectFile[]): Links {
  const runs = new Set(files.filter((f) => SOURCE_RE.test(f.path) || f.path.endsWith(".css")).map((f) => f.path));
  const aliases = aliasesOf(files);
  const find = (base: string | null) => {
    if (base === null) return null;
    // Source written for Node or tsc says "./x.js" for the file x.ts.
    const swapped = /\.jsx?$/.test(base) ? [base.replace(/\.js(x?)$/, ".ts$1"), base.replace(/\.js$/, ".tsx")] : [];
    return [...EXTENSIONS.map((e) => base + e), ...swapped].find((p) => runs.has(p)) ?? null;
  };
  const links: Links = {};
  for (const f of files) {
    if (!SOURCE_RE.test(f.path)) continue;
    const mine: Record<string, string | null> = {};
    for (const m of f.content.matchAll(SPEC_RE)) {
      const spec = m[2];
      if (/^\.{1,2}(\/|$)/.test(spec)) { mine[spec] = find(join(dirOf(f.path), spec)); continue; }
      if (spec.startsWith("/")) { mine[spec] = find(spec.slice(1)); continue; }
      const alias = aliases.find((a) => (a.exact ? spec === a.before : spec.startsWith(a.before) && spec.endsWith(a.after)));
      if (!alias) continue;
      const rest = spec.slice(alias.before.length, spec.length - alias.after.length);
      const hit = alias.targets.map((t) => find(t.replace("*", () => rest))).find(Boolean) ?? null;
      // An alias such as "lib*" may also match a package, so only "@/" and "~/" are surely ours.
      if (hit || /^[@~#]?\//.test(spec)) mine[spec] = hit;
    }
    if (Object.keys(mine).length) links[f.path] = mine;
  }
  return links;
}

/** Everything reachable from one file. */
function reach(links: Links, from: string, seen = new Set<string>()): Set<string> {
  for (const to of Object.values(links[from] ?? {})) if (to && !seen.has(to)) { seen.add(to); reach(links, to, seen); }
  return seen;
}

/** Packages imported anywhere in the project, for the import map. */
function bareSpecifiers(files: ProjectFile[], links: Links): string[] {
  const found = new Set<string>();
  for (const f of files) {
    if (!SOURCE_RE.test(f.path)) continue;
    for (const m of f.content.matchAll(SPEC_RE)) {
      const spec = m[2];
      if (/^[./]/.test(spec) || (links[f.path] && spec in links[f.path])) continue;
      // Node built-ins have no browser equivalent; skip rather than emit a
      // map entry that 404s and takes the whole preview down with it.
      if (spec.startsWith("node:")) continue;
      found.add(spec);
    }
  }
  return [...found];
}

function importMap(files: ProjectFile[], links: Links): Record<string, string> {
  const map: Record<string, string> = {};
  for (const spec of bareSpecifiers(files, links)) {
    map[spec] = PINS[spec] ?? `https://esm.sh/${spec}`;
  }
  // React's automatic JSX runtime is injected by Babel, so it is imported
  // without ever appearing in anyone's source.
  if (files.some((f) => /\.[jt]sx$/.test(f.path))) {
    map["react"] ??= PINS.react;
    map["react/jsx-runtime"] = PINS["react/jsx-runtime"];
    map["react/jsx-dev-runtime"] = PINS["react/jsx-dev-runtime"];
  }
  return map;
}

/** The `<body>` markup a project's own index.html declares, minus its module
 *  script — the loader takes over that job. */
function shellBody(files: ProjectFile[]): { body: string; entryHint: string | null } {
  const index = files.find((f) => f.path === "index.html" || f.path === "client/index.html");
  if (!index) return { body: '<div id="root"></div>', entryHint: null };
  const bodyMatch = index.content.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let body = bodyMatch ? bodyMatch[1] : index.content;
  const script = body.match(/<script[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/i);
  const entryHint = script ? script[1].replace(/^\.?\//, "") : null;
  body = body.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "");
  return { body, entryHint };
}

/** A value as JSON inside a <script>: "</script>" would end the script early, and "<!--" with
 *  "<script" would stop it from ending, so every other "<" is written as a code too. */
const inScript = (v: unknown) => JSON.stringify(v).replace(/<\/script>/gi, "<\\/script>").replace(/<(?!\\\/script>)/gi, "\\u003c");

const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((v) => v !== undefined) ?? null;

/** A plain website: a page with its own scripts and styles beside it and nothing to build. It
 *  runs as it is once those are put into the page. null when it is some other kind of project. */
function staticPage(files: ProjectFile[]): string | null {
  const page = files.find((f) => f.path === "index.html");
  if (!page || files.some((f) => f.path === "package.json" || /\.(tsx?|jsx)$/.test(f.path))) return null;
  const local = (url: string | null) => {
    if (!url || /^([a-z][\w+.-]*:|\/\/)/i.test(url)) return undefined;
    const at = join("", url.split(/[?#]/)[0]);
    return files.find((f) => f.path === at);
  };
  const scripts = /<script\b[^>]*>\s*<\/script>/gi;
  // Modules may import each other, which is the linker's work.
  if ([...page.content.matchAll(scripts)].some(([t]) => attr(t, "type") === "module" && local(attr(t, "src")))) return null;
  const late: string[] = [];
  const html = page.content
    .replace(/<link\b[^>]*>/gi, (t) => {
      const css = /stylesheet/i.test(attr(t, "rel") ?? "") ? local(attr(t, "href")) : undefined;
      return css ? `<style>${css.content.replace(/<\/style/gi, "<\\/style")}</style>` : t;
    })
    .replace(scripts, (t) => {
      const js = local(attr(t, "src"));
      if (!js) return t;
      const code = `<script>${js.content.replace(/<\/script/gi, "<\\/script")}</script>`;
      // An inline script cannot be deferred, so one that was goes last.
      if (/\s(defer|async)\b/i.test(t)) { late.push(code); return ""; }
      return code;
    });
  const end = html.toLowerCase().lastIndexOf("</body>");
  return end < 0 ? html + late.join("") : html.slice(0, end) + late.join("") + html.slice(end);
}

export function buildPreview(files: ProjectFile[], targetId: string): PreviewResult {
  // One document that already is the app.
  const single = files.find((f) => f.path === "index.html");
  if (targetId === "single-html" && single) {
    return { html: single.content, note: "The document itself, running as-is." };
  }

  const NO_BROWSER: Record<string, string> = {
    "node-api": "An Express service runs on Node, not in a page. Export it and `npm install && npm run dev` — the README has the commands.",
    "python-api": "A FastAPI service needs a Python runtime. Export it and `uvicorn app.main:app --reload`.",
    cli: "A command-line program has no page to render. Export it and run `node bin/cli.js --help`.",
    godot: "Godot projects open in the Godot editor. Export the folder, open project.godot, and press F5 — or drive the editor live from the MCP tab.",
    unity: "Unity projects open in the Unity editor. Export it into your project's Assets/ folder — or drive the editor live from the MCP tab.",
    unreal: "Unreal projects open in the Unreal editor. Export it, right-click the .uproject to generate project files — or drive the editor live from the MCP tab.",
  };
  if (NO_BROWSER[targetId]) return { reason: NO_BROWSER[targetId] };

  const page = staticPage(files);
  if (page) return { html: page, note: "The page with its own scripts and styles put in. Pictures and other linked files are not shown." };

  const sources = files.filter((f) => SOURCE_RE.test(f.path) || f.path.endsWith(".css"));
  if (!sources.length) return { reason: "No source files to run yet." };

  const { body, entryHint } = shellBody(files);

  // Next.js has no client entry to point at — it mounts app/page.tsx for you.
  // Synthesising one is what makes a generated Next app previewable at all.
  let entry = entryHint && files.some((f) => f.path === entryHint) ? entryHint : null;
  let synthetic: ProjectFile | null = null;
  if (!entry) entry = ENTRY_CANDIDATES.find((c) => files.some((f) => f.path === c)) ?? null;
  if (!entry) {
    const page = files.find((f) => /^(app|src\/app)\/page\.tsx$/.test(f.path));
    if (page) {
      synthetic = {
        path: "__preview_entry.tsx",
        content: `import { createRoot } from "react-dom/client";\nimport Page from "./${page.path}";\ncreateRoot(document.getElementById("root")!).render(<Page />);\n`,
      };
      entry = synthetic.path;
    }
  }
  if (!entry) {
    const only = sources.find((f) => SOURCE_RE.test(f.path));
    entry = only?.path ?? null;
  }
  if (!entry) return { reason: "Could not work out which file starts this project." };

  const all = synthetic ? [...files, synthetic] : files;
  const fileMap: Record<string, string> = {};
  for (const f of all) if (SOURCE_RE.test(f.path) || f.path.endsWith(".css")) fileMap[f.path] = f.content;

  const links = linkProject(all);
  const map = importMap(all, links);
  /* A stylesheet that a running module imports is added by the loader when that module loads.
     One nobody imports is global. So is one that only a Next layout imports: the page is mounted
     without its layouts, whose <html> and <body> cannot go inside this document. */
  const running = reach(links, entry);
  const imported = new Set(Object.values(links).flatMap((m) => Object.values(m)));
  const fromLayouts = new Set(synthetic ? all.filter((f) => /^(src\/)?app\/layout\.[jt]sx$/.test(f.path)).flatMap((f) => [...reach(links, f.path)]) : []);
  const globalCss = all.filter((f) => f.path.endsWith(".css") && !running.has(f.path) && (!imported.has(f.path) || fromLayouts.has(f.path))).map((f) => f.content).join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<script type="importmap">${inScript({ imports: map })}</script>
<style>
  html,body{margin:0;min-height:100%}
  #__err{position:fixed;inset:auto 0 0 0;max-height:52vh;overflow:auto;background:#1b0d12;color:#ffb4b4;
    font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;padding:12px 14px;white-space:pre-wrap;
    border-top:2px solid #ff5d5d;display:none;z-index:2147483647}
  #__err b{color:#fff}
</style>
<style id="__projectcss">${globalCss}</style>
</head>
<body>
${body}
<pre id="__err"></pre>
<script src="https://cdn.jsdelivr.net/npm/@babel/standalone@7.28.4/babel.min.js"></script>
<script>window.__FILES = ${inScript(fileMap)}; window.__ENTRY = ${inScript(entry)}; window.__LINKS = ${inScript(links)};</script>
<script>
${LOADER}
</script>
</body>
</html>`;

  return {
    html,
    linked: true,
    note: "Transpiled and linked in your browser. Dependencies come from esm.sh, so this needs a connection — the exported project does not.",
  };
}

/* The in-page linker. Kept as a string so it ships inside the generated
   document rather than being part of this app's bundle. */
const LOADER = String.raw`
(function () {
  var FILES = window.__FILES, ENTRY = window.__ENTRY, LINKS = window.__LINKS, missing = [];
  var cache = new Map(), building = new Set(), urls = [];

  function fail(title, e) {
    var box = document.getElementById("__err");
    box.style.display = "block";
    box.innerHTML = "<b>" + title + "</b>\n" + String((e && e.stack) || e);
    try { parent.postMessage({ __preview: "error", message: String((e && e.message) || e) }, "*"); } catch (_) {}
  }

  // The file an import means; null when it should be in the project and is not.
  function resolve(spec, from) {
    var mine = LINKS[from];
    return mine && Object.prototype.hasOwnProperty.call(mine, spec) ? mine[spec] : undefined;
  }

  function transpile(src, path) {
    var isTs = /\.tsx?$/.test(path), isX = /x$/.test(path);
    var presets = [];
    if (isTs) presets.push(["typescript", { allExtensions: true, isTSX: isX, onlyRemoveTypeImports: true }]);
    presets.push(["react", { runtime: "automatic" }]);
    return Babel.transform(src, { presets: presets, filename: path, sourceType: "module", compact: false }).code;
  }

  function link(path) {
    if (cache.has(path)) return Promise.resolve(cache.get(path));

    // A cycle would otherwise recurse forever. Import cycles are legal in ESM
    // but cannot be expressed with blob URLs, so say so plainly instead of
    // hanging the tab.
    if (building.has(path)) return Promise.reject(new Error("Import cycle through " + path + " — blob-linked previews cannot express one. Break the cycle and it will run."));
    building.add(path);

    if (path.slice(-4) === ".css") {
      var st = document.createElement("style");
      st.textContent = FILES[path];
      document.head.appendChild(st);
      var stub = URL.createObjectURL(new Blob(["export default {};"], { type: "text/javascript" }));
      cache.set(path, stub); building.delete(path); urls.push(stub);
      return Promise.resolve(stub);
    }

    var code;
    try { code = transpile(FILES[path], path); }
    catch (e) { building.delete(path); return Promise.reject(new Error(path + ": " + e.message)); }

    // Every import of a project file, already resolved. Anything not in LINKS is a package.
    var specRe = /(from\s*|import\s*|import\(\s*)(["'])([^"'\n]+)\2/g;
    var deps = [], m;
    while ((m = specRe.exec(code))) {
      var target = resolve(m[3], path);
      if (target === null) missing.push(path + ' imports "' + m[3] + '"');
      if (target && deps.indexOf(target) === -1) deps.push(target);
    }

    return deps.reduce(function (p, d) {
      return p.then(function () { return link(d); });
    }, Promise.resolve()).then(function () {
      var out = code.replace(specRe, function (whole, lead, q, spec) {
        var target = resolve(spec, path);
        var url = target && cache.get(target);
        return url ? lead + q + url + q : whole;
      });
      var url = URL.createObjectURL(new Blob([out], { type: "text/javascript" }));
      cache.set(path, url); building.delete(path); urls.push(url);
      return url;
    });
  }

  window.addEventListener("error", function (e) { fail("Runtime error", e.error || e.message); });
  window.addEventListener("unhandledrejection", function (e) { fail("Unhandled rejection", e.reason); });

  function boot() {
    link(ENTRY)
      .then(function (url) { return import(url); })
      .then(function () { try { parent.postMessage({ __preview: "ready" }, "*"); } catch (_) {} })
      .catch(function (e) { fail("Could not start the project", missing.length ? new Error("Not in this project: " + missing.join("; ") + ".\n" + ((e && e.message) || e)) : e); });
  }

  if (window.Babel) boot();
  else {
    var waited = 0;
    var t = setInterval(function () {
      if (window.Babel) { clearInterval(t); boot(); }
      else if ((waited += 60) > 12000) { clearInterval(t); fail("Compiler did not load", new Error("The in-browser transpiler could not be fetched. Preview needs a network connection; the exported project does not.")); }
    }, 60);
  }
})();
`;
