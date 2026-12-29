// The office suite, used the way a person uses it: real keys and a real mouse, then the things
// that lose work or look broken when they go wrong. Helpers are in office-helpers.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { start, reload, windowOf, open, saved, clickText, field, keys, rect, selectAll, lastChoice, tempDir, chooseFile, downloaded, unzip } from "./office-helpers.mjs";
import { test } from "./report.mjs";

const near = (got, want, what, slack = 2) => assert.ok(Math.abs(got - want) <= slack, `${what}: ${got}, expected ${want}`);

/** Every open app is still running and the page threw nothing. */
async function healthy(p) {
  assert.equal(await p.run(() => document.querySelector("[data-app-crashed]")?.textContent ?? null), null, "an app stopped working");
  assert.deepEqual(p.errors, []);
}

/* ── Writer ── */

const paragraph = (w) => `${w} .os-writer-page > p`;
const written = (p, w) => p.run((s) => document.querySelector(s)?.textContent.replace(/\u00a0/g, " ").trim() ?? null, paragraph(w));
/** What stands between the caret and the end of the document. */
const afterCaret = (p, w) => p.run((s) => {
  const page = document.querySelector(`${s} .os-writer-page`), at = getSelection();
  if (!at.isCollapsed || !page.contains(at.focusNode)) return "(the caret is not in the document)";
  const r = document.createRange();
  r.selectNodeContents(page);
  r.setStart(at.focusNode, at.focusOffset);
  return r.toString().trim();
}, w);

test("Writer keeps what is typed, in order, through a save, a close and a reload", { timeout: 90_000 }, async (t) => {
  const p = await start(t);
  const office = await open(p, "office");
  await p.clickOn(`${office} [data-office-new="writer"]`);
  let w = await windowOf(p, "writer");
  await p.clickOn(paragraph(w));
  // The first save lands in a pause in the middle of a word, and typing goes straight on.
  await keys(p, "the quick brown fox ju", 45);
  await p.until("the first save", (s) => !document.querySelector(`${s} [data-office-filebar]`).textContent.includes("Not saved yet"), [w]);
  await keys(p, "mps over the lazy dog", 45);
  assert.equal(await written(p, w), "the quick brown fox jumps over the lazy dog");
  assert.equal(await afterCaret(p, w), "", "the caret is still at the end");
  await p.shot("office-writer-typed");

  // This window was opened with no file, so it has to have noted the one it made.
  await reload(p);
  w = await windowOf(p, "writer");
  assert.equal(await written(p, w), "the quick brown fox jumps over the lazy dog", "the window comes back on its document");

  // Closed before the next save is due.
  const line = await rect(p, paragraph(w));
  await p.click(line.right - 4, line.bottom - 8);
  await keys(p, " and naps");
  await p.clickOn(`${w} button[aria-label="Close"]`);
  await p.until("the window to close", (s) => !document.querySelector(s), [w]);
  await clickText(p, `${await windowOf(p, "office")} button`, "Untitled");
  w = await windowOf(p, "writer");
  assert.equal(await written(p, w), "the quick brown fox jumps over the lazy dog and naps");

  await reload(p);
  w = await windowOf(p, "writer");
  assert.equal(await written(p, w), "the quick brown fox jumps over the lazy dog and naps");
  assert.equal(await p.run(() => Object.keys(window.__aios.stores.vfs.getState().nodes).filter((x) => x.endsWith(".wdoc")).length), 1, "one document, not a copy for each opening");
  await healthy(p);
});

test("Writer's page takes a paper size, a footer and comments", { timeout: 90_000 }, async (t) => {
  // Wide enough for A4 on its side, so the sheet is drawn at full size.
  const p = await start(t, { width: 1700, height: 1100 });
  const w = await open(p, "writer");
  const sheet = `${w} [data-writer-sheet]`, dialog = `${w} [data-writer-page-dialog]`;
  await p.clickOn(`${w} button[aria-label="Maximize"]`);
  await p.clickOn(`${w} button[aria-label="AI assistant"]`);
  const before = await rect(p, sheet);
  near(before.width, 8.5 * 96, "a Letter page's width");
  near(before.height, 11 * 96, "a Letter page's height");

  await t.test("A4 on its side changes the sheet's width and height", async () => {
    await p.clickOn(`${w} button[aria-label="Page setup"]`);
    // The paper menu has the focus already: a letter picks, Tab moves on.
    await p.until("the paper menu to have the focus", (d) => document.activeElement === document.querySelector(`${d} select`), [dialog]);
    await keys(p, "a");
    await p.key("Tab");
    await keys(p, "l");
    assert.deepEqual(await p.run((d) => [...document.querySelectorAll(`${d} select`)].map((s) => s.selectedOptions[0].text), dialog), ["A4", "Landscape"]);
    await p.clickOn(`${dialog} button[type="submit"]`);
    await p.until("the dialog to close", (d) => !document.querySelector(d), [dialog]);
    const now = await rect(p, sheet);
    near(now.width, 11.693 * 96, "width");
    near(now.height, 8.268 * 96, "height");
  });

  await t.test("a footer with page fields shows at the foot of the sheet", async () => {
    await p.clickOn(`${w} button[aria-label="Page setup"]`);
    const footer = await field(p, dialog, "footer");
    await p.clickOn(footer);
    await keys(p, "Page ");
    await p.clickOn(`${dialog} button[aria-label="Add the page number to the footer"]`);
    await p.clickOn(footer);
    await p.key("End");
    await keys(p, " of ");
    await p.clickOn(`${dialog} button[aria-label="Add the page count to the footer"]`);
    assert.equal(await p.run((s) => document.querySelector(s).value, footer), "Page {page} of {pages}");
    await p.clickOn(`${dialog} button[type="submit"]`);
    const at = await rect(p, `${sheet} [data-writer-line="footer"] button`), page = await rect(p, sheet);
    assert.equal(await p.run((s) => document.querySelector(`${s} [data-writer-line="footer"]`).textContent, sheet), "Page # of #");
    assert.ok(at.bottom <= page.bottom + 1 && at.top > page.bottom - 1.2 * 96, "the footer is in the bottom margin");
    await p.shot("office-writer-page");
  });

  await t.test("the sheet is still A4 with a footer on it", async () => {
    near((await rect(p, sheet)).height, 8.268 * 96, "height");
  });

  await t.test("a comment marks its text until it is resolved", async () => {
    await p.clickOn(paragraph(w));
    await keys(p, "please check this figure");
    const text = await p.run((s) => { const r = document.createRange(); r.selectNodeContents(document.querySelector(s)); const { left, right, top, height } = r.getBoundingClientRect(); return { left, right, y: top + height / 2 }; }, paragraph(w));
    await p.drag(text.left, text.y, text.right + 3, text.y);
    assert.equal(await p.run(() => getSelection().toString().trim()), "please check this figure");
    await p.clickOn(`${w} button[aria-label="Comment on the selected text"]`);
    await p.clickOn(`${w} textarea[aria-label="New comment"]`);
    await keys(p, "is this right");
    await p.clickOn(`${w} [data-writer-comments] button[type="submit"]`);
    const card = `${w} [data-writer-comment]`, mark = `${w} .os-writer-page [data-comment]`;
    const lit = () => p.run((s) => getComputedStyle(document.querySelector(s)).backgroundColor !== "rgba(0, 0, 0, 0)", mark);
    await p.until("the comment to be listed with its text", (s) => /please check this figure[\s\S]*is this right/.test(document.querySelector(s)?.textContent), [card]);
    assert.equal(await p.run((s) => document.querySelector(s).textContent, mark), "please check this figure");
    assert.ok(await lit(), "the commented text is marked");
    await p.shot("office-writer-comment");
    await clickText(p, `${card} button`, "Resolve");
    await p.until("the comment to say it is resolved", (s) => document.querySelector(s).textContent.includes("resolved"), [card]);
    assert.ok(!(await lit()), "the mark is gone");
    assert.equal(await written(p, w), "please check this figure", "the text is not touched");
  });
  await healthy(p);
});

/* ── Sheets ── */

const cell = (w, a) => `${w} [data-cell="${a}"]`;
const shows = (p, w, ...at) => p.run((s, list) => list.map((a) => document.querySelector(`${s} [data-cell="${a}"]`)?.textContent ?? null), w, at);
async function enter(p, w, a, text, end = "Enter") {
  await p.clickOn(cell(w, a));
  await keys(p, text);
  await p.key(end);
}
const book = (name, cells) => ({ path: `/documents/${name}.wsheet`, data: { v: 2, wb: { sheets: [{ name: "Sheet1", cells }] }, formats: {}, colWidths: {} } });

test("Sheets works out, edits, freezes and colours", { timeout: 150_000 }, async (t) => {
  const p = await start(t);

  await t.test("numbers add up, and a formula missing a part says so without closing the window", async () => {
    const w = await open(p, "sheets");
    await enter(p, w, "A1", "10");
    await enter(p, w, "A2", "20");
    await enter(p, w, "A3", "12.5");
    await enter(p, w, "A4", "=SUM(A1:A3)");
    await enter(p, w, "B1", "=MOD(5)");
    assert.deepEqual(await shows(p, w, "A1", "A2", "A3", "A4", "B1"), ["10", "20", "12.5", "42.5", "#VALUE!"]);
    await p.shot("office-sheets-values");
    await healthy(p);
  });

  await t.test("a chain of 3,000 formulas opens", async () => {
    // Each cell needs the one below it, so the first asks for all the rest at once.
    const cells = { A3000: "1" };
    for (let r = 1; r < 3000; r++) cells[`A${r}`] = `=A${r + 1}+1`;
    const w = await open(p, "sheets", book("chain", cells));
    assert.deepEqual(await shows(p, w, "A1", "A2"), ["3000", "2999"]);
    await healthy(p);
  });

  await t.test("Escape drops an edit, and one Undo takes back one edit", async () => {
    const w = await open(p, "sheets");
    await enter(p, w, "A1", "1");
    await enter(p, w, "A2", "2");
    await enter(p, w, "A1", "99", "Escape");
    assert.deepEqual(await shows(p, w, "A1", "A2"), ["1", "2"], "after Escape");
    await p.key("z", "ctrl");
    assert.deepEqual(await shows(p, w, "A1", "A2"), ["1", ""], "after one Undo");
    await p.key("z", "ctrl");
    assert.deepEqual(await shows(p, w, "A1", "A2"), ["", ""], "after two");
  });

  await t.test("a rule colours the numbers above 5 and no others", async () => {
    const w = await open(p, "sheets", book("rule", { A1: "3", A2: "5", A3: "6", A4: "9" }));
    const from = await rect(p, cell(w, "A1")), to = await rect(p, cell(w, "A4"));
    await p.drag(from.left + 40, from.top + 10, to.left + 40, to.top + 10);
    await p.clickOn(`${w} button[aria-label="Colour cells by value"]`);
    await p.clickOn(`${w} [data-sheet-rules] input[aria-label="Value"]`);
    await keys(p, "5");
    await clickText(p, `${w} [data-sheet-rules] button`, "Add to A1:A4");
    const green = "rgb(211, 249, 216)";
    const lit = () => p.run((s, g) => ["A1", "A2", "A3", "A4"].filter((a) => getComputedStyle(document.querySelector(`${s} [data-cell="${a}"]`)).backgroundColor === g), w, green);
    assert.deepEqual(await lit(), ["A3", "A4"]);
    await enter(p, w, "A1", "7");
    assert.deepEqual(await lit(), ["A1", "A3", "A4"], "the colour follows a new value");
    await p.shot("office-sheets-rule");
  });

  await t.test("rows and columns frozen at C3 stay in view while the rest scrolls", async () => {
    const cells = {};
    for (let r = 1; r <= 90; r++) for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXY") cells[`${c}${r}`] = `${c}${r}`;
    const w = await open(p, "sheets", book("freeze", cells));
    const freeze = `${w} select[aria-label="Freeze rows and columns"]`;
    await p.clickOn(cell(w, "C3"));
    await lastChoice(p, freeze);
    assert.equal(await p.run((s) => document.querySelector(s).selectedOptions[0].text, freeze), "Frozen: 2 rows, 2 columns");
    const a1 = await rect(p, cell(w, "A1")), b2 = await rect(p, cell(w, "B2")), grid = await rect(p, `${w} [data-sheet-grid]`);
    const x = Math.round(grid.left + grid.width * 0.6), y = Math.round(grid.top + grid.height * 0.6);
    for (const by of [{ deltaX: 0, deltaY: 700 }, { deltaX: 800, deltaY: 0 }]) await p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, ...by });
    await p.until("the grid to scroll both ways", (s) => { const g = document.querySelector(`${s} [data-sheet-grid]`); return g.scrollTop > 400 && g.scrollLeft > 400 && !document.querySelector(`${s} [data-cell="C3"]`); }, [w]);
    const seen = await p.until("the cells to line up with their frozen row and column", (at) => {
      const text = (px, py) => document.elementFromPoint(px, py)?.closest("[data-cell]")?.textContent;
      const s = { corner: text(at.ax, at.ay), top: text(at.x, at.ay), side: text(at.ax, at.y), body: text(at.x, at.y) };
      return s.top && s.side && s.body === s.top.replace(/\d+/, "") + s.side.replace(/\D+/, "") ? s : null;
    }, [{ x, y, ax: a1.left + a1.width / 2, ay: a1.top + a1.height / 2 }]);
    assert.equal(seen.corner, "A1");
    assert.match(seen.top, /^[D-Y]1$/, "row 1 is still on top, further along");
    assert.match(seen.side, /^A\d\d$/, "column A is still at the side, further down");
    for (const [a, was] of [["A1", a1], ["B2", b2]]) {
      const now = await rect(p, cell(w, a));
      near(now.left, was.left, `${a} from the left`, 1);
      near(now.top, was.top, `${a} from the top`, 1);
    }
    await p.shot("office-sheets-frozen");
  });

  await t.test("007 in a text cell is still 007 after a reload", async () => {
    let w = await open(p, "sheets");
    await p.clickOn(cell(w, "A1"));
    await lastChoice(p, `${w} select[aria-label="Number format"]`);
    await enter(p, w, "A1", "007");
    assert.deepEqual(await shows(p, w, "A1"), ["007"]);
    // Kept as text, with the mark in front. A plain 007 is also in the name of a cell of the long chain above.
    const file = await saved(p, "wsheet", "\"A1\":\"'007\"");
    await reload(p);
    await p.run((x) => { window.__aios.stores.wm.getState().closeAll(); window.__aios.open("sheets", { path: x }); }, file);
    w = await windowOf(p, "sheets");
    assert.deepEqual(await shows(p, w, "A1"), ["007"]);
  });

  const narrow = async () => {
    const w = await open(p, "sheets", book("narrow", { A1: "1", B1: "2" }));
    await p.run((s) => { const { wm } = window.__aios.stores, id = document.querySelector(s).dataset.windowId; wm.getState().resize(id, 380, 640, 40, 60); }, w);
    await p.until("the window to be 380 px wide", (s) => Math.round(document.querySelector(s).getBoundingClientRect().width) === 380, [w]);
    return w;
  };
  await t.test("a 380 px window has nothing wider than itself", async () => {
    const w = await narrow();
    await p.shot("office-sheets-380");
    assert.deepEqual(await p.run((s) => { const a = document.querySelector(`${s} .app-surface`); return [document.documentElement.scrollWidth - innerWidth, a.scrollWidth - a.clientWidth].map((n) => Math.max(0, n - 1)); }, w), [0, 0], "px too wide: page, app");
  });
  await t.test("a 380 px window still has room for the cells", async () => {
    const { width } = await rect(p, `${await narrow()} [data-sheet-grid]`);
    assert.ok(width >= 190, `the cells get ${Math.round(width)} of 380 px`);
  });
  await healthy(p);
});

/* ── Impress ── */

test("Impress keeps a new slide, its title and its notes across a reload", { timeout: 60_000 }, async (t) => {
  const p = await start(t);
  let w = await open(p, "impress");
  const slides = () => p.run((s) => [...document.querySelectorAll(`${s} [data-impress-sorter] button`)].map((b) => b.getAttribute("aria-label")), w);
  await p.clickOn(`${w} button[aria-label="New slide"]`);
  await selectAll(p, await field(p, w, "Title"));
  await keys(p, "Winter plan");
  await p.clickOn(await field(p, w, "Speaker notes"));
  await keys(p, "say hello first");
  const deck = ["Slide 1: Untitled deck", "Slide 2: Winter plan", "Slide 3: First slide"];
  assert.deepEqual(await slides(), deck);
  await p.shot("office-impress");
  await saved(p, "wslides", "say hello first");
  await reload(p);
  w = await windowOf(p, "impress");
  assert.deepEqual(await slides(), deck);
  await p.clickOn(`${w} button[aria-label="Slide 2: Winter plan"]`);
  const notes = await field(p, w, "Speaker notes");
  await p.until("the notes to be there", (s) => document.querySelector(s).value === "say hello first", [notes]);
  await healthy(p);
});

/* ── Base ── */

test("Base imports CSV files, joins and groups them, draws the result and keeps it", { timeout: 90_000 }, async (t) => {
  const p = await start(t), dir = tempDir(t);
  const w = await open(p, "base");
  const load = async (name, text, note) => {
    fs.writeFileSync(path.join(dir, name), text);
    await chooseFile(p, path.join(dir, name), async () => { await p.clickOn(`${w} button[aria-label="Import a file"]`); await clickText(p, `${w} [role="menuitem"]`, "Table from CSV"); });
    await p.until(`the note about ${name}`, (s, want) => document.querySelector(`${s} [data-base-note]`)?.textContent.includes(want), [w, note]);
  };
  await load("customers.csv", "id,name,zip\n1,Ann,01234\n2,Bo,98765\n3,Cy,00501\n", "Kept as text so nothing is lost: zip (leading zeros).");
  assert.equal(await p.run((s) => document.querySelector(`${s} input[aria-label="zip, row 1"]`).value, w), "01234");
  await p.shot("office-base-import");
  await load("orders.csv", "customer,amount\n1,10\n1,15\n2,40\n", "Imported 3 rows into orders.");

  await clickText(p, `${w} nav button`, "SQL query");
  const query = async (sql, rows) => {
    await selectAll(p, `${w} textarea[aria-label="SQL query"]`);
    await p.type(sql);
    assert.equal(await p.run((s) => document.querySelector(`${s} textarea[aria-label="SQL query"]`).value, w), sql);
    await p.clickOn(`${w} button[aria-label="Run query"]`);
    await p.until(`the answer to ${sql}`, (s, want) => JSON.stringify([...document.querySelectorAll(`${s} [data-base-result] tr`)].map((r) => [...r.children].map((c) => c.textContent))) === want, [w, JSON.stringify(rows)]);
  };
  await query("SELECT c.name, c.zip, o.amount FROM customers c JOIN orders o ON c.id = o.customer ORDER BY o.amount",
    [["name", "zip", "amount"], ["Ann", "01234", "10"], ["Ann", "01234", "15"], ["Bo", "98765", "40"]]);
  await query("SELECT c.zip, SUM(o.amount) AS total FROM customers c JOIN orders o ON c.id = o.customer GROUP BY c.zip ORDER BY total",
    [["zip", "total"], ["01234", "25"], ["98765", "40"]]);

  await p.clickOn(`${w} button[aria-label="Show result as a bar chart"]`);
  const bars = await p.until("two bars", (s) => { const b = [...document.querySelectorAll(`${s} [data-base-chart] rect[data-value]`)]; return b.length === 2 && b.map((x) => ({ v: x.dataset.value, h: x.getBoundingClientRect().height })); }, [w]);
  assert.deepEqual(bars.map((x) => x.v), ["25", "40"]);
  near(bars[0].h / bars[1].h, 25 / 40, "the bars are as tall as their numbers", 0.05);
  await p.shot("office-base-chart");

  // The driver answers a prompt with nothing typed, so this one is answered as OK on the name offered.
  await p.run(() => { window.prompt = (_, name) => name; });
  await p.clickOn(`${w} button[aria-label="Save result as a table"]`);
  await p.until("the result to be a table of its own", (s) => document.querySelector(`${s} [data-base-table="result"]`) && document.querySelector(`${s} [data-base-note]`)?.textContent.includes("Saved 2 rows as result."), [w]);
  assert.deepEqual(await p.run((s) => ["zip, row 1", "total, row 1"].map((l) => document.querySelector(`${s} input[aria-label="${l}"]`).value), w), ["01234", "25"]);
  await healthy(p);
});

/* ── Math ── */

test("Math survives a formula typed one key at a time", { timeout: 60_000 }, async (t) => {
  const p = await start(t);
  const w = await open(p, "math");
  const source = `${w} textarea[aria-label="LaTeX source"]`;
  await selectAll(p, source);
  let typed = "";
  for (const ch of "x = 1.") {
    await keys(p, ch);
    typed += ch;
    assert.equal(await p.run((s) => document.querySelector(s)?.value ?? "the app is gone", source), typed);
  }
  assert.equal(await p.run((s) => document.querySelector(`${s} [data-math-preview] math`)?.textContent, w), "x=1.");
  await p.shot("office-math");
  await healthy(p);
});

/* ── every app ── */

test("a window comes back on the document it had open after a reload", { timeout: 90_000 }, async (t) => {
  const p = await start(t);
  const APPS = {
    sheets: { ext: "wsheet", text: "kept", edit: (w) => enter(p, w, "A1", "kept"), read: (s) => document.querySelector(`${s} [data-cell="A1"]`).textContent },
    math: { ext: "wmath", text: "kept", edit: async (w) => { await selectAll(p, `${w} input[aria-label="Formula label"]`); await keys(p, "kept"); }, read: (s) => document.querySelector(`${s} input[aria-label="Formula label"]`).value },
    base: { ext: "wbase", text: "kept", edit: async (w) => { await selectAll(p, `${w} input[aria-label="name, row 1"]`); await keys(p, "kept"); await p.key("Tab"); }, read: (s) => document.querySelector(`${s} input[aria-label="name, row 1"]`).value },
  };
  for (const [app, a] of Object.entries(APPS)) await t.test(app, async () => {
    await a.edit(await open(p, app));
    await saved(p, a.ext, a.text);
    await reload(p);
    assert.equal(await p.run(a.read, await windowOf(p, app)), a.text);
  });
});

const WORDS = "Exported words";
const FILES = [
  { app: "writer", ext: "wdoc", data: { title: "t", blocks: [{ t: "p", runs: [{ text: WORDS }] }] }, menu: "Word document (.docx)", out: "docx", main: "word/document.xml" },
  { app: "sheets", ext: "wsheet", data: book("x", { A1: WORDS }).data, menu: "Excel workbook (.xlsx)", out: "xlsx", main: "xl/worksheets/sheet1.xml" },
  { app: "impress", ext: "wslides", data: { title: "t", slides: [{ layout: "title", title: WORDS }] }, menu: "PowerPoint (.pptx)", out: "pptx", main: "ppt/slides/slide1.xml" },
  { app: "draw", ext: "wdraw", data: { shapes: [{ id: "a", kind: "rect", x: 0, y: 0, w: 300, h: 80, fill: "#ffffff", stroke: "#1f2937", strokeW: 2, text: WORDS }], bg: "#ffffff" }, menu: "OpenDocument drawing (.odg)", out: "odg", main: "content.xml" },
  { app: "math", ext: "wmath", data: { formulas: [{ id: "f1", latex: "a^2", label: WORDS }], size: 28 }, menu: "LaTeX (.tex)", out: "tex", starts: `% ${WORDS}\n\\[ a^2 \\]` },
  { app: "base", ext: "wbase", data: { tables: [{ name: "t", columns: [{ name: "c", type: "text" }], rows: [[WORDS]] }], queries: [] }, menu: "Whole database (.json)", out: "json", starts: "{" },
];

test("every office app exports a real file", { timeout: 120_000 }, async (t) => {
  const p = await start(t), dir = tempDir(t);
  await p.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
  for (const f of FILES) await t.test(`${f.app} writes .${f.out}`, async () => {
    const w = await open(p, f.app, { path: `/documents/${f.app} out.${f.ext}`, data: f.data });
    await p.clickOn(`${w} button[aria-label="Export or download"]`);
    await clickText(p, `${w} [role="menuitem"]`, f.menu);
    const bytes = await downloaded(dir, `${f.app} out.${f.out}`), text = bytes.toString("utf8");
    if (f.starts) {
      assert.ok(text.startsWith(f.starts), text.slice(0, 80));
      if (f.out === "json") assert.deepEqual(JSON.parse(text).tables[0].rows, [[WORDS]]);
      return;
    }
    assert.equal(bytes.toString("latin1", 0, 4), "PK\x03\x04");
    const parts = unzip(bytes);
    assert.ok(parts.get(f.main)?.includes(WORDS), `${f.main} holds the words; the file has ${[...parts.keys()].join(", ")}`);
    // OpenDocument wants its type first and uncompressed, so that a program can tell what the file is.
    if (f.out === "odg") assert.equal(bytes.toString("latin1", 30, 38 + 43), "mimetypeapplication/vnd.oasis.opendocument.graphics");
  });
  await healthy(p);
});

test("the Import and Export menus open inside the window", { timeout: 60_000 }, async (t) => {
  const p = await start(t);
  const w = await open(p, "writer");
  const cut = [];
  for (const name of ["Import a file", "Export or download"]) {
    await p.clickOn(`${w} button[aria-label="${name}"]`);
    const menu = await rect(p, `${w} [role="menu"]`), app = await rect(p, `${w} .app-surface`);
    await p.shot(`office-menu-${name.split(" ")[0].toLowerCase()}`);
    if (menu.right > app.right + 1 || menu.left < app.left - 1) cut.push(`${name}: ${Math.round(Math.max(menu.right - app.right, app.left - menu.left))} of ${Math.round(menu.width)} px are cut off`);
  }
  assert.deepEqual(cut, []);
});
