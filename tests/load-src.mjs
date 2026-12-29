/** Loads a src file that imports `@/` stores or packages, with those imports stubbed, so the real
 *  file can be tested without a browser. Uses the project's TypeScript, or Node's own type
 *  stripping where the packages are not installed. */
import { readFileSync, writeFileSync } from "node:fs";
import * as nodeModule from "node:module";

const build = new URL("../.test-build/", import.meta.url);
const ts = await import("typescript").then((m) => m.default, () => null);

/** `stubs` maps an import specifier to a module URL (see `stub`). Any other relative or `@/lib/`
 *  import is taken from .test-build. Returns the URL of the built file; import() it, or use it as
 *  a stub for the next one. */
export function buildSrc(source, name, stubs = {}) {
  const text = readFileSync(new URL(`../${source}`, import.meta.url), "utf8");
  const js = ts
    ? ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    : nodeModule.stripTypeScriptTypes(text);
  const code = js.replace(/from "([^"]+)"/g, (_m, spec) => `from "${stubs[spec] ?? new URL(`${spec.replace("@/lib/", "").replace(/^\.\//, "")}.js`, build).href}"`);
  const file = new URL(name, build);
  writeFileSync(file, code);
  return file.href;
}

export const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
