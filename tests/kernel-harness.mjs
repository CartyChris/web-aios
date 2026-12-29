/** Runs the real src/kernel stores under node --test: Node strips the types, `@/` and
 *  extensionless imports resolve into src/, and zustand is a small stand-in so the tests
 *  need no packages and nothing is persisted. */
import { register } from "node:module";

const root = new URL("../", import.meta.url).href;
const zustand = `
export const create = () => (init) => {
  let state; const subs = new Set();
  const get = () => state;
  const set = (p) => { const prev = state; const n = typeof p === "function" ? p(state) : p; if (n === state) return; state = { ...state, ...n }; subs.forEach((f) => f(state, prev)); };
  const api = (sel) => (sel ? sel(state) : state);
  Object.assign(api, { getState: get, setState: set, subscribe: (f) => (subs.add(f), () => subs.delete(f)), persist: init.persist });
  state = init(set, get, api);
  return api;
};`;
const middleware = `
export const persist = (init, options) => Object.assign((...a) => init(...a), { persist: { getOptions: () => ({ partialize: (s) => s, merge: (p, c) => ({ ...c, ...p }), ...options }), setOptions() {}, rehydrate() {}, hasHydrated: () => true, onFinishHydration: () => () => {}, onHydrate: () => () => {} } });
export const createJSONStorage = () => ({});`;
const stubs = {
  zustand,
  "zustand/middleware": middleware,
  react: "export const useMemo = (f) => f(); export const useSyncExternalStore = () => null; export default {};",
  // The real registry imports every app. Any id is an installed app here.
  registry: "export const getApp = (id) => ({ id, name: id, icon: 'app' }); export const APPS = [];",
};
const hooks = `
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
const stubs = ${JSON.stringify(stubs)};
export async function resolve(spec, ctx, next) {
  const stub = stubs[spec] ?? (/kernel\\/registry$|^\\.\\/registry$/.test(spec) ? stubs.registry : null);
  if (stub) return { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true };
  const base = spec.startsWith("@/") ? ${JSON.stringify(root)} + "src/" + spec.slice(2) : /^\\.\\.?\\//.test(spec) && ctx.parentURL?.includes("/src/") ? new URL(spec, ctx.parentURL).href : null;
  if (base) for (const ext of ["", ".ts", "/index.ts"]) {
    const p = fileURLToPath(base + ext);
    if (existsSync(p) && statSync(p).isFile()) return { url: base + ext, format: "module-typescript", shortCircuit: true };
  }
  return next(spec, ctx);
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);

const mem = new Map();
class Storage { getItem(k) { return mem.get(k) ?? null; } setItem(k, v) { mem.set(k, String(v)); } removeItem(k) { mem.delete(k); } }
globalThis.Storage = Storage;
globalThis.localStorage = new Storage();
globalThis.window = { innerWidth: 1440, innerHeight: 900, localStorage, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.document = { visibilityState: "visible", addEventListener() {}, documentElement: { style: {}, dataset: {} } };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "0" });

/** Node 20 cannot load a .ts file; the kernel tests are skipped there. */
export const canLoadKernel = Boolean(process.features.typescript);
export const loadKernel = (name) => import(`${root}src/kernel/${name}.ts`);
