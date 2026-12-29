/** Opens the app's saved stores the way a page load does, on whatever localStorage holds: every
 *  store of src/kernel, src/lib and src/apps, the ones inside .tsx files included. TypeScript
 *  turns each file into CommonJS, packages are stand-ins, and `persist` here follows zustand's
 *  own order (read, version check, migrate, merge, save on change). */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
/** The project's TypeScript, or one installed beside this Node. */
export const ts = (() => {
  for (const from of ["typescript", path.join(path.dirname(process.execPath), "../lib/node_modules/typescript")]) try { return require(from); } catch { /* the next one */ }
  return null;
})();
const SRC = fileURLToPath(new URL("../src/", import.meta.url));

const isFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
/** Every file that keeps a store. */
const FILES = walk(SRC).filter((f) => /\.tsx?$/.test(f) && !f.includes("/vendor/") && /\bcreate(<|\()/.test(fs.readFileSync(f, "utf8")) && /\bpersist\(/.test(fs.readFileSync(f, "utf8")));

const compiled = new Map();
function compile(file) {
  if (!compiled.has(file)) compiled.set(file, ts.transpileModule(fs.readFileSync(file, "utf8"), { fileName: file, compilerOptions: { target: "ES2022", module: "commonjs", esModuleInterop: true, jsx: "react-jsx" } }).outputText.replaceAll("import.meta.url", "'file:///x'"));
  return compiled.get(file);
}

/** `saved` maps a key to the text in localStorage. Returns the stores by key, and what went wrong. */
export function openStores(saved) {
  const mem = new Map(Object.entries(saved)), errors = [], stores = {}, modules = new Map();
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); }, key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
  const noop = () => {}, node = () => ({ style: { setProperty: noop }, dataset: {}, setAttribute: noop, append: noop, appendChild: noop, addEventListener: noop, getContext: () => null });
  const document = { ...node(), visibilityState: "visible", documentElement: node(), body: node(), head: node(), createElement: node, querySelector: () => null, getElementById: () => null };
  const location = { href: "https://app.test/", origin: "https://app.test", pathname: "/", search: "", hash: "" };
  const window = { innerWidth: 1440, innerHeight: 900, localStorage, location, addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }) };

  const createJSONStorage = (get) => ({ getItem: (k) => JSON.parse(get().getItem(k)), setItem: (k, v) => get().setItem(k, JSON.stringify(v)), removeItem: (k) => get().removeItem(k) });
  const persist = (init, options) => (set, get, api) => {
    let o = { storage: createJSONStorage(() => localStorage), partialize: (s) => s, version: 0, merge: (p, c) => ({ ...c, ...p }), ...options };
    const save = () => o.storage.setItem(o.name, { state: o.partialize({ ...get() }), version: o.version });
    const raw = api.setState; api.setState = (p, r) => { raw(p, r); save(); };
    const fresh = init((p, r) => { set(p, r); save(); }, get, api);
    let opened;
    const rehydrate = () => {
      try {
        const v = o.storage.getItem(o.name), other = v && typeof v.version === "number" && v.version !== o.version;
        if (other && !o.migrate) errors.push(`${o.name}: saved as version ${v.version}, dropped`);
        set((opened = o.merge(other ? o.migrate?.(v.state, v.version) : v?.state, get() ?? fresh)), true);
        if (other && o.migrate) save();
        o.onRehydrateStorage?.(fresh)?.(opened);
      } catch (e) { errors.push(`${o.name}: ${e.stack}`); }
    };
    api.persist = { getOptions: () => o, setOptions: (n) => { o = { ...o, ...n }; }, rehydrate, hasHydrated: () => true, onFinishHydration: () => noop, onHydrate: () => noop };
    stores[o.name] = api;
    rehydrate();
    return opened ?? fresh;
  };
  const create = (init) => {
    if (!init) return create;
    let state; const subs = new Set(), get = () => state;
    const set = (p, whole) => { const was = state, n = typeof p === "function" ? p(state) : p; if (n === was) return; state = whole ? n : { ...state, ...n }; for (const f of subs) f(state, was); };
    const api = Object.assign((pick) => (pick ? pick(state) : state), { getState: get, setState: set, subscribe: (f) => (subs.add(f), () => subs.delete(f)) });
    state = init(set, get, api);
    return api;
  };
  const anything = new Proxy(function () {}, { get: (_t, k) => (k === "__esModule" ? true : k === "then" ? undefined : k === Symbol.toPrimitive ? () => "" : anything), apply: () => anything, construct: () => anything });
  const packages = { zustand: { create }, "zustand/middleware": { persist, createJSONStorage }, react: { Component: class {}, createContext: () => ({}), memo: (x) => x, forwardRef: (x) => x, lazy: (x) => x } };

  // Nothing here may keep the test run waiting: a poll, a batched save, a channel between tabs.
  const later = (f) => (...a) => f(...a).unref();
  const page = { window, document, localStorage, location, BroadcastChannel: undefined, setTimeout: later(setTimeout), setInterval: later(setInterval), getComputedStyle: () => ({ getPropertyValue: () => "0" }) };

  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const m = { exports: {} }; modules.set(file, m);
    const need = (s) => {
      if (packages[s]) return packages[s];
      const at = s.startsWith("@/") ? path.join(SRC, s.slice(2)) : s.startsWith(".") ? path.resolve(path.dirname(file), s) : null;
      const found = at && [".ts", ".tsx", "/index.ts", ""].map((e) => at + e).find(isFile);
      return found && /\.tsx?$/.test(found) ? load(found) : anything;
    };
    new Function("exports", "require", "module", ...Object.keys(page), `${compile(file)}\n//# sourceURL=${file}`)(m.exports, need, m, ...Object.values(page));
    return m.exports;
  }
  for (const f of FILES) load(f);
  return {
    stores, errors,
    state: (key) => stores[key].getState(),
    /** What each store would save now. */
    kept: () => Object.fromEntries(Object.entries(stores).map(([k, s]) => { const o = s.persist.getOptions(); return [k, JSON.parse(JSON.stringify(o.partialize({ ...s.getState() })))]; })),
    /** The version each store saves as. */
    versions: () => Object.fromEntries(Object.entries(stores).map(([k, s]) => [k, s.persist.getOptions().version])),
    /** The text localStorage holds under a key. */
    disk: (key) => mem.get(key) ?? null,
    module: (p) => load(path.join(SRC, p)),
  };
}
