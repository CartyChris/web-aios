/* The shell's design tokens and the rules that use them (docs/DESIGN.md).
 *
 * These read the stylesheet and the shell sources, the way the viewport and
 * status-bar tests do, because the thing being protected is a set of numbers
 * and names that drift silently: a touch target that slips from 40px to 34px,
 * a hover tint that vanishes on a light theme, a transition that starts
 * animating box-shadow on a phone. Each assertion fails if that happens. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { relativeLuminance, contrastRatio } from "../.test-build/contrast.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const css = read("src/app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** The text between the braces that open at `open`, nesting respected. */
function body(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}
/** Every block whose header is exactly `header`, as the text inside it. */
function blocks(header, src = css) {
  const re = new RegExp(header.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{", "g");
  const out = [];
  for (let m; (m = re.exec(src)); ) out.push(body(src, m.index + m[0].length - 1));
  return out;
}
/** Flat `selector { declarations }` rules inside a block of text. */
const rules = (text) => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), decl: m[2] }));
const ruleFor = (text, needle) => rules(text).filter((r) => r.sel.split(",").some((s) => s.trim() === needle));

const tokenBlock = blocks(":root").find((b) => b.includes("--os-space-1"));
const NAMES = [
  ...[1, 2, 3, 4, 5, 6].map((n) => `--os-space-${n}`),
  ...["xs", "sm", "md", "lg", "pill"].map((n) => `--os-radius-${n}`),
  ...[1, 2, 3, 4].map((n) => `--os-elev-${n}`),
  ...["2xs", "xs", "sm", "md", "lg", "xl"].map((n) => `--os-text-${n}`),
  ...[1, 2, 3].map((n) => `--os-dur-${n}`),
  "--os-ease-out", "--os-ease-in-out", "--os-focus-ring", "--os-focus-offset", "--os-touch",
  ...[1, 2, 3].map((n) => `--os-wash-${n}`),
  "--os-muted", "--os-warn", "--os-ok", "--os-danger",
];
const decl = (name) => new RegExp(`${name}:\\s*([^;]+);`).exec(tokenBlock)?.[1].trim();

test("the token block defines every documented name, all under the --os- prefix", () => {
  assert.ok(tokenBlock, "no :root block holds the --os- tokens");
  for (const n of NAMES) assert.ok(decl(n), `${n} is not defined`);
  // Tailwind owns --radius-sm, --text-xs, --ease-out and --shadow-md. An
  // unprefixed name here would restyle rounded-sm and text-xs in all 63 apps.
  for (const [, name] of tokenBlock.matchAll(/(--[a-z0-9-]+)\s*:/g)) assert.match(name, /^--os-/, `${name} must carry the --os- prefix`);
  assert.equal(decl("--os-text-2xs"), "11px", "11px is the type floor");
});

test("every token is in docs/DESIGN.md, and the doc names no token that does not exist", () => {
  const doc = read("docs/DESIGN.md");
  for (const n of NAMES) assert.ok(doc.includes(n), `docs/DESIGN.md does not mention ${n}`);
  const real = new Set(NAMES);
  for (const [, n] of doc.matchAll(/(--os-[a-z0-9-]+)/g)) {
    if (/^--os-(space|radius|elev|text|dur|wash)-$/.test(n)) continue; // a family written as --os-space-N
    assert.ok(real.has(n) || css.includes(`${n}:`) || /^--os-(top|icon-radius)$/.test(n), `docs/DESIGN.md names ${n}, which is not defined`);
  }
});

test("motion: durations multiply --motion, stay under 200ms and are zero when motion is off", () => {
  for (const n of [1, 2, 3]) {
    const m = new RegExp(`^calc\\((\\d+)ms \\* var\\(--motion, 1\\)\\)$`).exec(decl(`--os-dur-${n}`) ?? "");
    assert.ok(m, `--os-dur-${n} must be calc(Nms * var(--motion, 1)), got ${decl(`--os-dur-${n}`)}`);
    assert.ok(Number(m[1]) < 200, `--os-dur-${n} is ${m[1]}ms, the limit is under 200`);
  }
  assert.ok(Number(/\((\d+)ms/.exec(decl("--os-dur-1"))[1]) < Number(/\((\d+)ms/.exec(decl("--os-dur-3"))[1]), "the steps must get longer");
  const reduce = blocks("@media (prefers-reduced-motion: reduce)").join("\n");
  const off = blocks('.motion-off, :root[data-motion="0"]').join("\n");
  for (const n of [1, 2, 3]) {
    assert.match(reduce, new RegExp(`--os-dur-${n}:\\s*0ms`), `--os-dur-${n} is not 0ms under prefers-reduced-motion`);
    assert.match(off, new RegExp(`--os-dur-${n}:\\s*0ms`), `--os-dur-${n} is not 0ms under .motion-off`);
  }
});

test("focus: one ring token, wider when more contrast is asked for", () => {
  assert.equal(decl("--os-focus-ring"), "2px solid var(--accent)");
  assert.match(css, /:focus-visible\s*\{\s*outline:\s*var\(--os-focus-ring\);\s*outline-offset:\s*var\(--os-focus-offset\);/);
  assert.match(blocks("@media (prefers-contrast: more)").join("\n"), /--os-focus-ring:\s*3px solid var\(--accent\)/);
  assert.match(blocks("@media (prefers-contrast: more)").join("\n"), /--os-muted:\s*var\(--text\)/);
});

test("touch: 40px is the token, and every control family follows it on a coarse pointer", () => {
  assert.ok(Number.parseFloat(decl("--os-touch")) >= 40, `--os-touch is ${decl("--os-touch")}`);
  const coarse = blocks("@media (pointer: coarse)").join("\n");
  for (const sel of [".os-btn", ".os-input", "button.os-chip", ".os-icon-btn", ".os-win-btn", ".os-dot", ".os-menu-item", ".os-tap", ".os-titlebar"]) {
    const found = rules(coarse).filter((r) => r.sel.split(",").some((s) => s.trim() === sel) && /min-height:\s*var\(--os-touch\)/.test(r.decl));
    assert.ok(found.length > 0, `${sel} has no min-height: var(--os-touch) on a coarse pointer`);
  }
  assert.ok(rules(coarse).some((r) => r.sel.startsWith("[data-topbar] :is(.os-btn") && /min-height:\s*var\(--os-touch\)/.test(r.decl)), "top bar controls");
  assert.ok(rules(coarse).some((r) => r.sel === "[data-topbar] .os-chip" && /background-clip:\s*padding-box/.test(r.decl)), "top bar chips keep a 28px tint inside the 40px box");
  assert.doesNotMatch(coarse, /min-height:\s*3\d(px)?\b/, "an old 3Xpx touch height is still in a coarse rule");
});

test("pointer: with a mouse the same controls are at least 28px", () => {
  const fine = blocks("@media (pointer: fine)").join("\n");
  assert.ok(ruleFor(fine, ".os-btn").some((r) => /min-height:\s*28px/.test(r.decl)));
  assert.ok(ruleFor(fine, ".os-input").some((r) => /min-height:\s*28px/.test(r.decl)));
  assert.ok(rules(fine).some((r) => r.sel.startsWith("[data-topbar]") && /min-height:\s*28px/.test(r.decl)), "top bar controls");
  assert.match(css, /\.os-dot\s*\{[^}]*min-width:\s*28px;\s*min-height:\s*28px/, "window dots are 12px to see and 28px to hit");
  assert.match(css, /\.os-win-btn\s*\{[^}]*width:\s*34px;\s*height:\s*28px/);
});

test("contrast: --os-muted clears 4.5:1 on bg, bg2 and the solid panel of every theme", () => {
  const share = Number(/^color-mix\(in srgb, var\(--muted\) (\d+)%, var\(--text\)\)$/.exec(decl("--os-muted"))?.[1]);
  assert.ok(share > 0 && share <= 100, `--os-muted must be color-mix(in srgb, var(--muted) N%, var(--text)), got ${decl("--os-muted")}`);
  const src = read("src/kernel/themes.ts");
  const block = src.slice(src.indexOf("export const THEMES"), src.indexOf("/* Wallpapers"));
  const hex = (h) => { h = h.replace("#", ""); if (h.length === 3) h = [...h].map((c) => c + c).join(""); const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const L = (c) => relativeLuminance(...c);
  const re = /^\s*t\(\s*"([a-z0-9]+)",\s*"[^"]*",\s*(?:true|false),\s*"(#[0-9a-fA-F]{3,6})",\s*"(#[0-9a-fA-F]{3,6})",\s*"[^"]*",\s*"(#[0-9a-fA-F]{3,6})",\s*"(#[0-9a-fA-F]{3,6})",\s*"(#[0-9a-fA-F]{3,6})",/gm;
  const themes = [...block.matchAll(re)].map((m) => ({ id: m[1], bg: hex(m[2]), bg2: hex(m[3]), panel: hex(m[4]), text: hex(m[5]), muted: hex(m[6]) }));
  assert.ok(themes.length >= 50, `parsed ${themes.length} themes; the parser has stopped matching`);
  const bad = [];
  for (const t of themes) {
    const mixed = t.muted.map((v, i) => (v * share + t.text[i] * (100 - share)) / 100);
    for (const [where, bgc] of [["bg", t.bg], ["bg2", t.bg2], ["panel-solid", t.panel]]) {
      const r = contrastRatio(L(mixed), L(bgc));
      if (r < 4.5) bad.push(`${t.id} on ${where}: ${r.toFixed(2)}`);
    }
  }
  assert.deepEqual(bad, [], `muted text under 4.5:1 -> ${bad.join(", ")}`);
});

test("contrast: placeholders and labels use the derived muted, and the old utility is remapped", () => {
  assert.match(css, /::placeholder\s*\{\s*color:\s*var\(--os-muted\);\s*opacity:\s*1;/);
  assert.match(css, /\.os-label\s*\{[^}]*color:\s*var\(--os-muted\)/);
  assert.match(blocks("@layer utilities").join("\n"), /\.text-\\\[var\\\(--muted\\\)\\\]\s*\{\s*color:\s*var\(--os-muted\)/);
});

test("washes: white overlays are remapped to the theme's own text colour, inside the utilities layer", () => {
  assert.match(decl("--os-wash-1"), /color-mix\(in srgb, var\(--text\) \d+%, transparent\)/);
  const layer = blocks("@layer utilities").join("\n");
  for (const n of [5, 6]) assert.match(layer, new RegExp(`\\.bg-white\\\\/${n}\\b[^{]*\\{[^}]*var\\(--os-wash-1\\)`));
  for (const n of [8, 10]) assert.match(layer, new RegExp(`\\.bg-white\\\\/${n}\\b[^{]*\\{[^}]*var\\(--os-wash-2\\)`));
  assert.match(layer, /\.border-white\\\/10[^{]*\{[^}]*var\(--border\)/);
  const hover = blocks("@media (hover: hover)", layer).join("\n");
  assert.match(hover, /\.hover\\:bg-white\\\/10:hover[^{]*\{[^}]*var\(--os-wash-2\)/, "hover tints belong behind (hover: hover) so a tap does not leave one stuck");
  assert.match(hover, /\.hover\\:bg-white\\\/6:hover[^{]*\{[^}]*var\(--os-wash-1\)/);
});

test("blur: unprefixed only, none behind full-screen layers on a phone or without transparency", () => {
  assert.doesNotMatch(css, /-webkit-backdrop-filter/);
  const coarse = blocks("@media (pointer: coarse)").join("\n");
  assert.ok(ruleFor(coarse, ".os-scrim").some((r) => /backdrop-filter:\s*none/.test(r.decl)), "a phone must not blur the whole screen behind the launcher");
  assert.doesNotMatch(coarse, /\.glass\s*\{/, "the blur a person chose for glass bars is theirs: only the full-screen scrim is dropped on touch");
  assert.ok(ruleFor(blocks("@media (prefers-reduced-transparency: reduce)").join("\n"), ".os-scrim").some((r) => /backdrop-filter:\s*none/.test(r.decl)));
  for (const f of ["Launcher", "CommandPalette"]) {
    const src = read(`src/shell/${f}.tsx`);
    assert.match(src, /os-scrim/, `${f} must use the shared scrim`);
    assert.doesNotMatch(src, /backdrop-blur|backdropFilter/, `${f} stacks its own blur on the scrim`);
  }
});

/* The shell sources under test. pets.tsx is left alone on purpose (the brief
   keeps pets as they were), and GgufSetup.tsx and webmcp.ts belong to the
   model-setup work. */
const SKIP = new Set(["pets.tsx", "GgufSetup.tsx", "webmcp.ts"]);
const shell = readdirSync(new URL("../src/shell/", import.meta.url)).filter((f) => /\.tsx?$/.test(f) && !SKIP.has(f));

test("motion in the shell: transitions name transform or opacity, with token durations", () => {
  assert.ok(shell.length > 20, "the shell file list is empty");
  const problems = [];
  for (const f of shell) {
    const src = read(`src/shell/${f}`);
    for (const [, lit] of src.matchAll(/(?:"([^"\n]*)"|`([^`]*)`)/g).map((m) => [m[0], m[1] ?? m[2] ?? ""])) {
      for (const tok of lit.split(/\s+/)) {
        if (/^transition(?:-all|-colors|-shadow|-\[.*\])?$/.test(tok)) problems.push(`${f}: class "${tok}" transitions more than transform and opacity`);
      }
    }
    for (const m of src.matchAll(/transition:\s*(?:[A-Za-z.]+ \? )?"([^"]*)"/g)) {
      if (m[1] === "none") continue;
      for (const part of m[1].split(",")) {
        if (!/^\s*(transform|opacity)\s/.test(part)) problems.push(`${f}: inline transition "${part.trim()}" is not transform or opacity`);
        if (!/var\(--os-dur-\d\)/.test(part)) problems.push(`${f}: inline transition "${part.trim()}" has no token duration`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("windows: a focus change fades opacity and swaps a token shadow, it does not animate box-shadow", () => {
  const src = read("src/shell/Window.tsx");
  assert.match(src, /boxShadow:\s*focused \? "var\(--os-elev-4\)" : "var\(--os-elev-2\)"/);
  assert.match(src, /transition:\s*"opacity var\(--os-dur-2\) var\(--os-ease-out\)"/);
  assert.doesNotMatch(src, /shadow-\[/, "an ad-hoc shadow is back in Window.tsx");
  assert.match(src, /className="os-dot group"/);
});

test("type: nothing in the shell or in Settings is set under 11px", () => {
  const files = [...shell.filter((f) => f.endsWith(".tsx")).map((f) => `src/shell/${f}`), "src/apps/Settings.tsx"];
  const tiny = [];
  for (const f of files) for (const m of read(f).matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) if (Number(m[1]) < 11) tiny.push(`${f}: ${m[0]}`);
  assert.deepEqual(tiny, []);
  assert.match(css, /\.os-label\s*\{[^}]*font-size:\s*max\(var\(--os-text-2xs\)/);
  assert.match(css, /\.os-chip\b[^}]*font-size:\s*max\(var\(--os-text-2xs\)/);
});

test("phone shell: 40px hit areas for the page dots and the home indicator, a name on every switcher card", () => {
  const src = read("src/shell/MobileShell.tsx");
  assert.match(src, /aria-label=\{`Page \$\{i \+ 1\}`\}[\s\S]{0,120}h-\[40px\] w-\[40px\]/);
  assert.match(src, /h-\[40px\] w-\[160px\][^"]*"[\s\S]{0,200}h-1 w-32/, "the home indicator pill sits inside a 40px button");
  assert.match(src, /aria-label=\{`Open \$\{w\.title\}`\}/);
  assert.match(src, /aria-label="App switcher"/);
  assert.match(src, /className="os-btn[^"]*"[^>]*aria-label="App switcher"|aria-label="App switcher"[^>]*className="os-btn/);
});

test("overlays: the launcher, the palette and the shortcut sheet are named dialogs with the shared empty state", () => {
  for (const [f, label] of [["Launcher", "Launcher"], ["CommandPalette", "Command palette"], ["ShortcutSheet", "Keyboard shortcuts"]]) {
    assert.match(read(`src/shell/${f}.tsx`), new RegExp(`role="dialog"\\s+aria-modal="true"\\s+aria-label="${label}"`), `${f} is not a named modal dialog`);
  }
  for (const f of ["Launcher", "CommandPalette", "ShortcutSheet"]) {
    const src = read(`src/shell/${f}.tsx`);
    assert.match(src, /className="os-empty/, `${f} has no empty state`);
    assert.match(src, /os-empty-title/);
    assert.match(src, />(Show all apps|Clear search|Clear filter)<\/button>/, `${f}: an empty state needs a way out`);
  }
  assert.match(read("src/shell/CommandPalette.tsx"), /role="listbox"[\s\S]{0,400}role="option"/);
});

/* ── Status colours and light themes ───────────────────────────────────────── */

const hexRgb = (h) => { h = h.replace("#", ""); if (h.length === 3) h = [...h].map((c) => c + c).join(""); const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const mix = (a, b, share) => a.map((v, i) => (v * share + b[i] * (100 - share)) / 100);
const ratio = (a, b) => contrastRatio(relativeLuminance(...a), relativeLuminance(...b));

test("contrast: warning, success and error text clears 4.5:1 on every light theme, preset or profile", () => {
  const themes = [];
  const src = read("src/kernel/themes.ts");
  const block = src.slice(src.indexOf("export const THEMES"), src.indexOf("/* Wallpapers"));
  for (const m of block.matchAll(/^\s*t\(\s*"([a-z0-9]+)",\s*"[^"]*",\s*false,\s*"(#[0-9a-fA-F]+)",\s*"(#[0-9a-fA-F]+)",\s*"[^"]*",\s*"(#[0-9a-fA-F]+)",/gm)) themes.push({ id: m[1], grounds: [m[2], m[3], m[4]] });
  assert.ok(themes.length >= 19, `parsed ${themes.length} light themes`);
  const presets = themes.length;
  for (const m of read("src/kernel/profiles.ts").matchAll(/theme\("([\w-]+)",\s*"[^"]*",\s*false,\s*\{([^}]*)\}/g)) {
    themes.push({ id: m[1], grounds: [/"--panel-solid":\s*"(#[0-9a-fA-F]+)"/.exec(m[2])?.[1]].filter(Boolean) }); // a profile's --bg is the desktop behind the panels, not a ground for text
  }
  assert.ok(themes.length > presets, "no light profile theme was parsed");
  const root = blocks(":root");
  const light = blocks(':root[data-scheme="light"]')[0];
  assert.ok(light, "no light-theme block");
  const raw = root.find((b) => /--warn:\s*#/.test(b));
  const bad = [];
  for (const name of ["warn", "ok", "danger"]) {
    const fill = hexRgb(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]+)`).exec(raw)[1]);
    const m = new RegExp(`--os-${name}:\\s*color-mix\\(in srgb, var\\(--${name}\\) (\\d+)%, black\\)`).exec(light);
    assert.ok(m, `--os-${name} is not darkened on light themes`);
    const fg = mix(fill, [0, 0, 0], Number(m[1]));
    for (const t of themes) for (const g of t.grounds) {
      // the plain surface, and the 15% tinted box the same colour is often written on
      for (const [what, bgc] of [["", hexRgb(g)], [" tinted", mix(fill, hexRgb(g), 15)]]) {
        const r = ratio(fg, bgc);
        if (r < 4.5) bad.push(`${name} on ${t.id} ${g}${what}: ${r.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(bad, [], bad.join(", "));
});

test("status text uses the readable tokens: utilities remapped, no raw fill colour in a color: value", () => {
  const layer = blocks("@layer utilities").join("\n");
  for (const n of ["warn", "ok", "danger"]) assert.match(layer, new RegExp(`\\.text-\\\\\\[var\\\\\\(--${n}\\\\\\)\\\\\\][^{]*\\{\\s*color:\\s*var\\(--os-${n}\\)`), `text-[var(--${n})] is not remapped`);
  const bad = [];
  for (const dir of ["src/apps", "src/shell"]) {
    for (const f of readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true }).filter((n) => /\.tsx?$/.test(n))) {
      read(`${dir}/${f}`).split("\n").forEach((line, i) => {
        // the value of each color: key, up to the next key
        for (const m of line.matchAll(/(?<![A-Za-z-])color:((?:[^,{}]|\{[^}]*\})*)/g)) if (/var\(--(warn|ok|danger)\)/.test(m[1])) bad.push(`${dir}/${f}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(bad, []);
});

test("theme: colour scheme comes from the theme's own dark flag, not a list of ids", () => {
  const src = read("src/shell/Desktop.tsx");
  assert.match(src, /const scheme = resolveTheme\(settings\)\.dark \? "dark" : "light";\s*root\.style\.colorScheme = scheme;\s*root\.dataset\.scheme = scheme;/);
  assert.doesNotMatch(src, /\["sakura"/);
});

test("theme: tokens are written in a layout effect, so the wallpaper reads the new ones", () => {
  // Wallpaper is a child of the shell and reads --bg and friends in its own effect. React
  // runs a child's effect before its parent's, and every layout effect before any effect.
  const src = read("src/shell/Desktop.tsx");
  const write = src.indexOf("root.style.setProperty(k, v)");
  assert.ok(write > 0, "the token write has moved");
  const opener = [...src.slice(0, write).matchAll(/use(Layout)?Effect\(\(\) => \{/g)].at(-1);
  assert.equal(opener[0].startsWith("useLayoutEffect"), true, "the token write must be a layout effect");
  assert.match(read("src/shell/Wallpaper.tsx"), /\[kind, animate, motion, themeId, accent, accent2, customVars\]/);
});

test("touch: a dropdown is drawn by us, because Safari ignores min-height on its native one", () => {
  const css = read("src/app/globals.css");
  const rule = css.match(/select\.os-input:not\(\[multiple\], \[size\]\) \{([^}]*)\}/);
  assert.ok(rule, "the select rule is gone");
  assert.match(rule[1], /-webkit-appearance: none;\s*appearance: none;/);
  assert.match(rule[1], /background-image: linear-gradient/, "without the native look it needs its own arrow");
});

test("dock: an icon's size is CSS, not an svg attribute (Safari rejects calc() there)", () => {
  assert.doesNotMatch(read("src/shell/Dock.tsx"), /size="calc\(/);
});

test("layout: the global min-width reset is in the base layer, so min-w-* utilities can win", () => {
  const css = read("src/app/globals.css");
  assert.match(css, /@layer base \{\s*\* \{ box-sizing: border-box; min-width: 0; \}\s*\}/);
  assert.equal((css.match(/^\* \{[^}]*min-width/gm) ?? []).length, 0, "an unlayered * { min-width } beats every utility");
});

test("contrast: the colours of source code clear 4.5:1 on every built-in theme", () => {
  const src = read("src/kernel/themes.ts");
  const block = src.slice(src.indexOf("export const THEMES"), src.indexOf("/* Wallpapers"));
  const C = '"(#[0-9a-fA-F]{3,6})"', re = new RegExp(`^\\s*t\\(\\s*"([a-z0-9]+)",\\s*"[^"]*",\\s*(true|false),\\s*${C},\\s*${C},\\s*"[^"]*",\\s*${C},\\s*${C},\\s*${C},\\s*${C},\\s*${C}`, "gm");
  const themes = [...block.matchAll(re)].map((m) => ({ id: m[1], dark: m[2] === "true", bg: m[3], panel: m[5], text: m[6], accent: m[8], accent2: m[9] }));
  assert.ok(themes.length >= 50, `parsed ${themes.length} themes`);
  const root = blocks(":root").find((b) => /--warn:\s*#/.test(b)), light = blocks(':root[data-scheme="light"]')[0];
  const status = (name, dark) => { const fill = hexRgb(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]+)`).exec(root)[1]); return dark ? fill : mix(fill, [0, 0, 0], Number(new RegExp(`--os-${name}:[^;]*?(\\d+)%`).exec(light)[1])); };
  const bad = [];
  let seen = 0;
  for (const m of css.matchAll(/(\.tk-[a-z](?:, \.tk-[a-z])*) \{ color: color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, var\(--text\)\)/g)) {
    seen++;
    for (const t of themes) {
      const hue = m[2] === "accent" || m[2] === "accent2" ? hexRgb(t[m[2]]) : status(m[2].replace("os-", ""), t.dark);
      const fg = mix(hue, hexRgb(t.text), Number(m[3]));
      for (const g of [t.bg, t.panel]) { const r = ratio(fg, hexRgb(g)); if (r < 4.5) bad.push(`${m[1]} on ${t.id}: ${r.toFixed(2)}`); }
    }
  }
  assert.equal(seen, 5, "the rules for source code were all found");
  assert.deepEqual(bad, []);
});
