#!/usr/bin/env node
/* Everything a person could be relying on, as lists of names: apps, tools, themes, shortcuts,
   saved stores, settings, commands. tests/inventory.test.mjs fails when a name in
   tests/inventory.json is gone, so nothing is removed by accident.

   Usage:  node scripts/inventory.mjs           what is here now, counted
           node scripts/inventory.mjs --write   add what is new to tests/inventory.json
   It only ever adds. Taking a name out is a decision, made by hand in that file. */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const RECORD = join(ROOT, "tests/inventory.json");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const walk = (dir, out = []) => {
  for (const e of readdirSync(dir)) { const f = join(dir, e); if (statSync(f).isDirectory()) walk(f, out); else if (/\.tsx?$/.test(f)) out.push(f); }
  return out;
};
/** The text from `start` up to `end`. */
const part = (src, start, end) => { const a = src.indexOf(start); if (a < 0) throw new Error(`inventory: "${start}" is not in the source any more`); const b = src.indexOf(end, a + start.length); return src.slice(a, b < 0 ? undefined : b); };
const ids = (src, re = /\bid: "([^"]+)"/g) => [...src.matchAll(re)].map((m) => m[1] ?? m[2]);
const names = (list) => [...new Set(list)].sort();

export function inventory() {
  const settings = read("src/kernel/settings.ts"), providers = read("src/lib/providers.ts");
  const all = walk(join(ROOT, "src")).map((f) => readFileSync(f, "utf8"));
  const wmActions = part(read("src/kernel/wm.ts"), "export interface WMState", "\n}");
  return {
    apps: names(ids(part(read("src/kernel/registry.tsx"), "export const APPS", "const byId"))),
    "saved stores": names(all.flatMap((s) => [...s.matchAll(/["'`](webaios\.[a-z][\w.-]*\.v\d+)["'`]/g)].map((m) => m[1]))),
    shortcuts: names(ids(part(settings, "export const DEFAULT_KEYBINDS", "\n};"), /^\s+"([\w.]+)":/gm)),
    settings: names(ids(part(settings, "const DEFAULTS: Settings", "\n};"), /^ {2}(\w+):/gm)),
    "AI settings": names(ids(part(settings, "export interface AISettings", "\n}"), /^ {2}(\w+)\??:/gm)),
    "window commands": names(ids(wmActions, /^ {2}(\w+): \(/gm)),
    profiles: names(ids(part(read("src/kernel/profiles.ts"), "export const PROFILES", "\n];"))),
    themes: names(ids(part(read("src/kernel/themes.ts"), "export const THEMES", "\n];"), /\("([a-z0-9-]+)"|\bid: "([^"]+)"/g)),
    wallpapers: names(ids(part(read("src/kernel/themes.ts"), "export const WALLPAPERS", "\n] as const"))),
    widgets: names(ids(part(read("src/shell/Widgets.tsx"), "export const WIDGET_KINDS", "\n] as const"))),
    layouts: names(ids(part(read("src/lib/zones.ts"), "export const LAYOUTS", "\n];"))),
    providers: names(ids(providers, /^ {4}id: "([^"]+)"/gm)),
    models: names([...providers.matchAll(/models: \[([^\]]*)\]/g)].flatMap((m) => ids(m[1], /"([^"]+)"/g))),
    "assistant tools": names(["aios-agent", "operator", "webtool-spec", "day-tool-spec"].flatMap((f) => ids(read(`src/lib/${f}.ts`), /\bname: "([a-z_]+)",\s*(?:args|props|desc)/g))),
    "terminal commands": names(ids(part(read("src/lib/shell-run.ts"), "const HELP:", "export const COMMANDS"), /^ {4}\["([^"]+)"/gm)),
    icons: names(ids(part(read("src/shell/icons.tsx"), "export const ICONS", "export interface IconProps"), /^\s{2}([a-zA-Z]\w*):/gm)),
    pets: names(ids(part(read("src/kernel/pets.ts"), "export const SPECIES", "\n];"))),
  };
}

export const recorded = () => (existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, "utf8")) : {});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const now = inventory(), was = recorded();
  for (const [k, v] of Object.entries(now)) console.log(`${k}: ${v.length}${was[k] ? ` (${was[k].length} recorded, ${v.filter((n) => !was[k].includes(n)).length} new)` : ""}`);
  if (process.argv.includes("--write")) {
    for (const [k, v] of Object.entries(now)) was[k] = names([...(was[k] ?? []), ...v]);
    writeFileSync(RECORD, `${JSON.stringify(was, null, 1)}\n`);
  }
}
