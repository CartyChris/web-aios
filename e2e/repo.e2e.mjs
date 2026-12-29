// A project from GitHub in Code Studio. GitHub itself is never asked: the page's request to its
// own /api/proxy is answered here, with a small archive made like GitHub's.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch } from "./browser.mjs";
import { archive, githubFor } from "./repo-helpers.mjs";
import { chooseModel, openApp, press, reload, says, startModel, write } from "./ai-helpers.mjs";

const FILES = {
  "README.md": "# Harbour\n\nA small shop.\n",
  "src/cart.js": "export function total(items) {\n  return items.length;\n}\n",
  "src/login.js": "export const login = () => true;\n",
  "logo.png": Buffer.from([137, 80, 78, 71, 0, 1, 2]),
};
const ADDRESS = "https://codeload.github.com/harbour/shop/zip/HEAD";

async function start(t, archives) {
  const b = await launch({ width: 1500, height: 900 });
  t.after(() => b.close());
  const p = await b.desktop();
  const asked = await githubFor(t, b, archives);
  return { p, asked };
}
/** Type an address into Code Studio and open it. */
async function openProject(p, address) {
  const win = await openApp(p, "ide");
  await press(p, `${win} button`, "Open from GitHub");
  await write(p, `${win} [aria-label="Project address"]`, address);
  await press(p, `${win} button`, "Open project");
  return win;
}
const openCart = async (p, win) => {
  await press(p, `${win} [data-path="src"]`);
  await press(p, `${win} [data-path="src/cart.js"]`);
};
const EDITOR = '[aria-label="Editing src/cart.js"]';

test("a project opens, a change is marked and downloaded as a patch, and both are there after a reload", { timeout: 120_000 }, async (t) => {
  const { p, asked } = await start(t, { [ADDRESS]: archive("shop-HEAD", FILES) });
  const win = await openProject(p, "harbour/shop");
  await says(p, win, /harbour\/shop/);
  assert.deepEqual(asked, [ADDRESS]);
  await says(p, win, /1 file left out: 1 not text/);
  await openCart(p, win);

  const text = `${win} ${EDITOR}`;
  await press(p, text);
  await p.run((s) => { const el = document.querySelector(s), at = el.value.indexOf("items.length"); el.setSelectionRange(at, at + "items.length".length); }, text);
  await p.type("items.reduce((a, i) => a + i.price, 0)");
  await p.until("the file to be marked in the tree", (s) => document.querySelector(`${s} [data-path="src/cart.js"]`)?.dataset.mark === "changed", [win]);
  await p.shot("repo-edited");

  await press(p, `${win} button`, "Changes 1");
  await says(p, win, /items\.length[\s\S]*items\.reduce/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-repo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await p.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
  await press(p, `${win} button`, "Download patch");
  let patch = "";
  for (const end = Date.now() + 10_000; !patch && Date.now() < end; await p.pause(100)) {
    try { patch = fs.readFileSync(path.join(dir, "shop.patch"), "utf8"); } catch { /* not there yet */ }
  }
  assert.equal(patch, [
    "diff --git a/src/cart.js b/src/cart.js", "--- a/src/cart.js", "+++ b/src/cart.js", "@@ -1,3 +1,3 @@",
    " export function total(items) {", "-  return items.length;", "+  return items.reduce((a, i) => a + i.price, 0);", " }", "",
  ].join("\n"));

  await reload(p);
  await says(p, win, /harbour\/shop/);
  await p.until("the change to be there again", (s) => document.querySelector(s)?.value.includes("items.reduce"), [text]);
  await says(p, win, /Changes 1/);
  assert.equal(asked.length, 1, "the project was not fetched a second time");
  assert.deepEqual(p.errors, []);
});

test("search opens the line it found, and Revert brings the original back", { timeout: 120_000 }, async (t) => {
  const { p } = await start(t, { [ADDRESS]: archive("shop-HEAD", FILES) });
  const win = await openProject(p, "https://github.com/harbour/shop");
  await press(p, `${win} button`, "Search");
  await write(p, `${win} [aria-label="Find in all files"]`, "items.LENGTH");
  await says(p, win, /1 line in 1 file\./);
  await press(p, `${win} button`, "src/cart.js line 2");
  await p.until("the cursor to be on line 2", (s) => { const el = document.querySelector(s); return document.activeElement === el && el.selectionStart === el.value.indexOf("\n") + 1; }, [`${win} ${EDITOR}`]);
  await p.type("// here\n");
  await press(p, `${win} button`, "Changes 1");
  await press(p, `${win} button`, "Revert src/cart.js");
  await says(p, win, /No changes/);
  await press(p, `${win} button`, "Files");
  assert.equal(await p.run((s) => document.querySelector(s).value, `${win} ${EDITOR}`), FILES["src/cart.js"]);
  assert.deepEqual(p.errors, []);
});

test("an answer about the project changes only the file that was accepted", { timeout: 120_000 }, async (t) => {
  const block = (file, text) => `EDIT "${file}"\n\`\`\`\`\`\n${text}\n\`\`\`\`\``;
  const model = await startModel(t, [{ when: ".", reply: `The cart counts instead of adding.\n\n${block("src/cart.js", "export const total = () => 42;")}\n${block("NOTES.md", "Unwanted")}` }]);
  const { p } = await start(t, { [ADDRESS]: archive("shop-HEAD", FILES) });
  await chooseModel(p, model);
  const win = await openProject(p, "harbour/shop");
  await press(p, `${win} button`, "Ask");
  await write(p, `${win} [aria-label="Ask about this project"]`, "Why is the cart total wrong?");
  await press(p, `${win} form button`, "Ask");
  await says(p, `${win} [data-project-answer]`, /counts instead of adding[\s\S]*src\/cart\.js/);
  await p.shot("repo-answer");
  await press(p, `${win} button`, "Reject the change to NOTES.md");
  await press(p, `${win} button`, "Accept the change to src/cart.js");
  await press(p, `${win} button`, "Changes 1");
  await says(p, win, /export const total = \(\) => 42;/);
  assert.equal(await p.run((s) => document.querySelectorAll(`${s} [data-path="NOTES.md"]`).length, win), 0);
  assert.deepEqual(p.errors, []);
});

test("a project that is too big, or not there, is refused in words", { timeout: 90_000 }, async (t) => {
  const { p } = await start(t, { [ADDRESS]: { status: 413, json: { error: "Response exceeds the 5 MB proxy limit." } } });
  const win = await openProject(p, "harbour/shop");
  await says(p, win, /too big to open here[\s\S]*github\.com\/harbour\/shop\/tree\/main\/src/);
  await write(p, `${win} [aria-label="Project address"]`, "harbour/nothing");
  await press(p, `${win} button`, "Open project");
  await says(p, win, /no public project there/);
  await write(p, `${win} [aria-label="Project address"]`, "https://example.com/a/b");
  await press(p, `${win} button`, "Open project");
  await says(p, win, /not a GitHub project/);
  assert.deepEqual(p.errors, []);
});
