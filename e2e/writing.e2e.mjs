// Writing code and notes: the coloured copy lies exactly under the text box, the keys of an
// editor work and can be undone, and an empty app offers a first step that does something.
import assert from "node:assert/strict";
import { launch, test } from "./report.mjs";
import { openApp, press, says } from "./ai-helpers.mjs";

const LIMIT = { timeout: 90_000 };
const BOX = ".code-box";

async function start(t, size, app) {
  const b = await launch(size);
  t.after(() => b.close());
  const p = await b.desktop();
  if (!size.mobile) await openApp(p, app);
  else {
    // A phone shows one app at a time, without a window around it.
    await p.run((id) => { window.__aios.bus.emit("app:open", { appId: id }); window.__aios.bus.emit("shell:show-app", { appId: id }); }, app);
    await p.until("the app to fill the screen", () => !!document.querySelector(".app-surface .starter"));
  }
  return p;
}
const box = (p) => p.run((s) => { const e = document.querySelector(s); return { text: e.value, a: e.selectionStart, b: e.selectionEnd, top: e.scrollTop }; }, BOX);
/** Where the two layers put the same text: their heights, widths and how far each is scrolled. */
const layers = (p) => p.run((s) => {
  const e = document.querySelector(s), c = document.querySelector(".code-under .code-text"), at = e.getBoundingClientRect(), is = c.getBoundingClientRect();
  // innerText would add its own line ends between the rows.
  return { box: e.scrollHeight, copy: is.height, shown: e.clientHeight, width: [e.clientWidth, Math.round(is.width)], off: Math.round(is.top - at.top), scrolled: e.scrollTop, same: [...c.children].map((r) => (r.textContent === "\n" ? "" : r.textContent)).join("\n") === e.value };
}, BOX);
function lies(l, what) {
  assert.ok(l.same, `${what}: the copy holds the same text`);
  assert.equal(l.width[0], l.width[1], `${what}: both wrap at the same width`);
  assert.ok(Math.abs(Math.max(l.copy, l.shown) - l.box) <= 2, `${what}: both are as tall, ${l.copy} and ${l.box}`);
  assert.equal(l.off + Math.round(l.scrolled), 0, `${what}: the copy is scrolled with the box`);
}

for (const [where, size] of [["a desktop", { width: 1280, height: 800 }], ["a phone", { width: 390, height: 844, mobile: true }]]) {
  test(`code is coloured exactly under the text box on ${where}`, LIMIT, async (t) => {
    const p = await start(t, size, "ide");
    await press(p, ".starter", "Web page");
    await p.until("the editor", (s) => document.querySelector(s)?.value.includes("<button"), [BOX]);
    assert.ok(await p.run(() => document.querySelectorAll(".code-under span").length > 30), "words are coloured");
    lies(await layers(p), "as opened");

    // Long lines that wrap, tabs, letters from elsewhere, and enough lines to scroll.
    await p.run((s) => {
      const e = document.querySelector(s), line = (n) => `\tconst row${n} = "${"wide words and \u6f22\u5b57 and e\u0301 ".repeat(1 + (n % 7))}"; // ${n}`;
      const text = "/* a comment\n   over lines */\n" + Array.from({ length: 120 }, (_, n) => line(n)).join("\n") + "\n\n";
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(e, text);
      e.dispatchEvent(new Event("input", { bubbles: true }));
    }, BOX);
    await p.until("the copy to follow", (s) => document.querySelectorAll(".code-under .code-text > div").length === document.querySelector(s).value.split("\n").length, [BOX]);
    await p.pause(150);
    lies(await layers(p), "a long file");
    await p.run((s) => { document.querySelector(s).scrollTop = 900; }, BOX);
    await p.pause(150);
    const l = await layers(p);
    assert.ok(l.scrolled >= 890);
    lies(l, "scrolled");
    await p.shot(`code-${where.replace(" ", "-")}`);
    assert.deepEqual(p.errors, []);
  });
}

test("Enter, Tab, comments and brackets do what an editor does, and Undo takes them back", LIMIT, async (t) => {
  const p = await start(t, {}, "ide");
  await press(p, ".starter", "Script");
  await p.until("the script", (s) => document.querySelector(s)?.value.includes("primes"), [BOX]);
  await p.run((s) => { const e = document.querySelector(s); e.focus(); e.select(); }, BOX);
  await p.type("function a() {");
  await p.key("Enter");
  await p.type("one();");
  await p.key("Enter");
  await p.type("two();");
  assert.equal((await box(p)).text, "function a() {\n  one();\n  two();");
  await p.key("/", "ctrl");
  assert.equal((await box(p)).text, "function a() {\n  one();\n  // two();");
  // The same keys open the shortcut sheet everywhere else. Here they must not: give it time to come.
  await p.pause(700);
  assert.equal(await p.run(() => !!document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]')), false, "the shortcut sheet opened over the code");
  await p.run((s) => document.querySelector(s).setSelectionRange(15, 30), BOX);
  await p.key("Tab");
  assert.equal((await box(p)).text, "function a() {\n    one();\n    // two();");
  await p.key("Tab", "shift");
  assert.equal((await box(p)).text, "function a() {\n  one();\n  // two();");
  await p.run(() => document.execCommand("undo"));
  await p.run(() => document.execCommand("undo"));
  await p.run(() => document.execCommand("undo"));
  assert.equal((await box(p)).text, "function a() {\n  one();\n  two();", "three steps back, one each");
  // Escape and then Tab goes on to the next control instead of writing.
  await p.key("Escape");
  await p.key("Tab");
  assert.equal(await p.run((s) => document.activeElement === document.querySelector(s), BOX), false);
  assert.equal((await box(p)).text, "function a() {\n  one();\n  two();");
  // What was written is in Files.
  await p.until("the file to be saved", () => Object.values(window.__aios.stores.vfs.getState().nodes).some((n) => n.path === "/code/script.js" && n.content.startsWith("function a()")));
  assert.deepEqual(p.errors, []);
});

test("a note starts from its headings, its boxes can be ticked, and today is one note", LIMIT, async (t) => {
  const p = await start(t, {}, "notes");
  await press(p, ".starter", "Today");
  await p.until("the note", () => /- \[ \]/.test(document.querySelector("[data-note-editor]")?.value ?? ""));
  await press(p, ".os-task input");
  await p.until("the tick in the text", () => /- \[x\]/.test(document.querySelector("[data-note-editor]").value));
  await p.until("the tick in the file", () => Object.values(window.__aios.stores.vfs.getState().nodes).some((n) => n.path.startsWith("/notes/") && n.content.includes("- [x]")));
  assert.deepEqual(p.errors, []);
});

test("DeepSeek Harness has its settings in rows, and a first thing to ask", LIMIT, async (t) => {
  const p = await start(t, { width: 1280, height: 800 }, "deepseek-harness");
  const g = await p.until("its settings", () => { const e = document.querySelector(".dsh-grid"); const r = e?.getBoundingClientRect(); return r?.height ? { h: r.height, fields: e.querySelectorAll("select, input").length } : null; });
  assert.equal(g.fields, 6);
  assert.ok(g.h < 130, `six settings in at most two rows, not ${g.h} px`);
  await press(p, ".starter", /^List my notes/);
  await says(p, "body", /List my notes/);
  assert.equal(await p.run(() => document.querySelector('textarea[aria-label="Message"]').value.startsWith("List my notes")), true);
  assert.deepEqual(p.errors, []);
});
