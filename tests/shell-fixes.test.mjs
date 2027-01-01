/* Small shell and app fixes that a stylesheet or a source file can show (no DOM here). */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("System Monitor draws a window's icon instead of printing its name, and the row may wrap", () => {
  const src = read("src/apps/Monitor.tsx");
  assert.doesNotMatch(src, /<span>\{w\.icon\}<\/span>/, "the icon name is printed as text");
  assert.match(src, /<div key=\{w\.id\} className="flex flex-wrap [^"]*">\s*<Icon name=\{w\.icon\} size=\{13\} className="shrink-0" \/>/);
});

test("the palette shows a focused box while its code loads, and opens with what was typed there", () => {
  const part = read("src/kernel/lazypart.tsx");
  assert.match(part, /Body \? <Body \{\.\.\.props\} \/> : Waiting \? <Waiting \{\.\.\.props\} \/> : null/);
  const parts = read("src/shell/lazy-parts.tsx");
  assert.match(parts, /m\.CommandPalette \}\)\), PaletteWaiting\)/, "the palette has no waiting shell");
  assert.match(parts, /function PaletteWaiting[\s\S]*?<input\s+autoFocus\s+onChange=\{\(e\) => \{ typeAhead\.text = e\.target\.value; \}\}/);
  assert.match(parts, /e\.key === "Escape"\) onClose\(\)/, "a shell that cannot be closed");
  assert.match(read("src/shell/CommandPalette.tsx"), /const \[q, setQ\] = useState\(\(\) => typeAhead\.text\);/);
});

test("a browser tab's title button is at least 28px tall in pixels, not in 14px rems", () => {
  const src = read("src/apps/Browser.tsx");
  const button = /role="tab"[\s\S]{0,300}?className="([^"]*)"/.exec(src)?.[1] ?? "";
  assert.match(button, /\bmin-h-\[28px\]/);
  assert.match(button, /\bself-stretch\b/);
});

test("the phone mounts AIOS Chat's panel and listeners once, outside the home and app views", () => {
  const phone = read("src/shell/MobileShell.tsx");
  assert.equal((phone.match(/<AiosChatPanel \/>/g) ?? []).length, 1);
  assert.equal((phone.match(/<AiosChat \/>/g) ?? []).length, 0, "the whole chat is mounted in one view again");
  assert.ok(phone.indexOf("<AiosChatPanel />") < phone.indexOf('{view === "app" && activeWin'), "the panel is inside a view");
  const part = read("src/shell/aios-chat-part.tsx");
  const [button, place] = part.slice(part.indexOf("export function AiosChatButton")).split("export function AiosChatPanel");
  assert.doesNotMatch(button, /bus\.on/);
  assert.match(place, /\["aios-chat:open", "aios-chat:ask"\]\.map\(\(e\) => bus\.on\(e, later\(e\)\)\)/, "what is asked before the code is there waits for it");
  const chat = read("src/shell/AiosChatPanel.tsx");
  assert.equal((chat.match(/bus\.on\("aios-chat:(ask|open)"/g) ?? []).length, 2);
  assert.doesNotMatch(read("src/shell/AiosChat.tsx"), /bus\.on\("aios-chat:/);
});

test("an approval question is shown whole in the toast that carries its Approve button", () => {
  const src = read("src/shell/LiveToasts.tsx");
  assert.match(src, /job\.status === "blocked" \? "max-h-40 overflow-y-auto whitespace-pre-wrap \[overflow-wrap:anywhere\]" : "truncate"/);
  assert.match(src, /max-h-40 overflow-y-auto whitespace-pre-wrap [^"]*\[overflow-wrap:anywhere\]">\{n\.body\}/, "the notification that asks carries the same buttons");
  assert.match(src, /flex-col gap-1\.5 overflow-y-auto/, "a tall stack must scroll, or its buttons are off the screen");
});
