/** Loads a file under src/ that binds stores through `@/`, with those stores replaced by stubs, so
 *  the binding itself can be tested in Node. `stubs` is keyed by path under src ("kernel/vfs");
 *  anything else that cannot be found on disk becomes an object of do-nothing functions.
 *  `canLoad` is false where TypeScript is neither a dependency nor installed beside node. */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const src = fileURLToPath(new URL("../src/", import.meta.url));
let ts = null;
for (const id of ["typescript", path.join(path.dirname(process.execPath), "../lib/node_modules/typescript")]) {
  try { ts ??= require(id); } catch { /* try the next place */ }
}
export const canLoad = ts !== null;

export function loadBound(rel, stubs = {}) {
  const cache = new Map();
  const get = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const m = { exports: {} };
    cache.set(file, m);
    const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { target: "ES2022", module: "commonjs", esModuleInterop: true, jsx: "react-jsx" } }).outputText;
    const req = (id) => {
      const base = id.startsWith("@/") ? path.join(src, id.slice(2)) : id.startsWith(".") ? path.resolve(path.dirname(file), id) : null;
      const name = base ? path.relative(src, base).replaceAll("\\", "/") : id;
      if (name in stubs) return stubs[name];
      const hit = base && [base, `${base}.ts`, `${base}.tsx`].find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
      return hit ? get(hit) : new Proxy({}, { get: (_t, k) => (k === "__esModule" ? true : () => ({})) });
    };
    vm.runInThisContext(`(function(module,exports,require){${js}\n})`, { filename: file })(m, m.exports, req);
    return m.exports;
  };
  return get(path.join(src, rel));
}
