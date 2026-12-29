// The everyday things: icons, windows, the command palette, Notes, Files, the Terminal, Tasks,
// the Calendar and a reset, done with a real mouse and keyboard.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { check, chooseFiles, doubleTap, file, openApp, place, placeWhere, saveFiles, seen, shiftTap, slowModel, tap, tempDir } from "./desktop-helpers.mjs";

const DESKTOP = {}, PHONE = { width: 402, height: 874, mobile: true };
const same = (a, b) => Boolean(a && b) && a.every((n, i) => Math.abs(n - b[i]) <= 1);
const button = (win, name) => `${win} button[aria-label="${name}"]`;

/* ── Icons ────────────────────────────────────────────────────────────────── */

check("typing in a document never touches the desktop icon that was selected", DESKTOP, async (p) => {
  const icon = (id) => `[data-desktop-icon="${id}"]`;
  const selected = (id) => p.until(`${id} to look selected`, (css) => document.querySelector(css)?.className.includes("ring-1"), [icon(id)]);

  // On the desktop itself Backspace does remove a selected icon, so the rest proves something.
  await shiftTap(p, icon("d_swarm"));
  await selected("d_swarm");
  await p.key("Backspace");
  await p.until("the selected icon to be removed", (css) => !document.querySelector(css), [icon("d_swarm")]);

  await shiftTap(p, icon("d_chat"));
  await selected("d_chat");
  await palette(p, "Open Writer");
  await seen(p, PICKED, "Open Writer");
  await p.key("Enter");
  // A new document has a heading, and an empty paragraph under it.
  await tap(p, ".os-writer-page > p");
  await p.type("the kettle is onn");
  await p.key("Backspace");
  await p.until("Writer to show the text less its last letter", () => document.querySelector(".os-writer-page > p").textContent.replaceAll("\u00a0", " ").trim() === "the kettle is on");
  assert.ok(await p.run((css) => Boolean(document.querySelector(css)), icon("d_chat")), "the selected icon is still on the desktop");
  await p.shot("desktop-icon-writer");

  // The same with an icon that a click opened, and a plain text box.
  await tap(p, '[data-window-id] button[aria-label="Close"]');
  await tap(p, icon("d_notes"));
  await tap(p, "button", "+ New note");
  await tap(p, "[data-note-editor]");
  await p.type("buy oat milkk");
  await p.key("Backspace");
  await p.until("the note to end in the corrected text", () => document.querySelector("[data-note-editor]").value.endsWith("buy oat milk"));
  assert.deepEqual(await p.run(() => [...document.querySelectorAll("[data-desktop-icon]")].map((e) => e.dataset.desktopIcon)), ["d_chat", "d_atlas", "d_ide", "d_notes"]);
});

/* ── Windows ──────────────────────────────────────────────────────────────── */

check("a maximized window comes back maximized, and un-maximizing gives the old size", DESKTOP, async (p) => {
  const win = await openApp(p, "notes");
  const before = await place(p, win);
  await tap(p, button(win, "Maximize"));
  const full = await placeWhere(p, win, "the window to fill the width of the screen", (r) => r?.[0] === 0 && r[2] === 1280);
  assert.ok(full[3] > before[3], "it is taller too");
  await tap(p, button(win, "Minimize"));
  await placeWhere(p, win, "the window to leave the screen", (r) => r === null);
  await tap(p, 'button[title="Restore Notes"]');
  await placeWhere(p, win, "the window to come back full size", (r) => same(r, full));
  await p.shot("desktop-restored-maximized");
  await tap(p, button(win, "Restore"));
  await placeWhere(p, win, `the window to return to ${before}`, (r) => same(r, before));
});

check("after switching desktop, close and snap keys leave the window you cannot see alone", DESKTOP, async (p) => {
  const hidden = await openApp(p, "notes");
  const before = await place(p, hidden);
  await p.key("2", "ctrl");
  await placeWhere(p, hidden, "the first desktop's window to be out of sight", (r) => r === null);
  await p.key("ArrowLeft", "ctrl", "alt");
  await p.key("w", "ctrl");

  // With a window in sight the same keys act on that one.
  const front = await openApp(p, "files");
  await place(p, front);
  await p.key("ArrowLeft", "ctrl", "alt");
  await placeWhere(p, front, "the visible window to fill the left half", (r) => r?.[0] === 0 && r[2] === 640);
  await p.shot("desktop-snapped-left");
  await p.key("w", "ctrl");
  await placeWhere(p, front, "the visible window to close", (r) => r === null);
  await p.key("w", "ctrl");

  await p.key("1", "ctrl");
  await placeWhere(p, hidden, "the first desktop's window to be where it was", (r) => same(r, before));
});

/* ── Command palette ──────────────────────────────────────────────────────── */

const GARDEN = "# Garden\n\nLift the crocus bulbs before the frost.\n";
const PALETTE = '[role="dialog"][aria-label="Command palette"]', BOX = `${PALETTE} input`;
/** A row of the palette. The desktop's icons are options of a list too. */
const ROW = `${PALETTE} [role="option"]`, PICKED = `${ROW}[aria-selected="true"]`;
/** Open the palette, by its key or by the phone's button, and type into it. */
async function palette(p, text, phone = false) {
  if (phone) await tap(p, 'button[aria-label="Command palette"]'); else await p.key("k", "ctrl");
  await p.until("the palette's box to have the keyboard", (css) => document.activeElement?.matches(css), [BOX]);
  await p.type(text);
}
const showsText = (p, text) => p.until(`a note showing "${text}"`, (t) => [...document.querySelectorAll("[data-note-editor]")].some((e) => e.value.includes(t)), [text]);

check("the palette finds a file by the words in it, and Enter opens it", DESKTOP, async (p) => {
  await saveFiles(p, { "/notes/garden.md": GARDEN });
  await palette(p, "crocus bulbs");
  await p.until("the result to show the line the words are on", (css) => [...document.querySelectorAll(css)].some((o) => o.textContent.includes("garden.md") && o.textContent.includes("Lift the crocus bulbs")), [ROW]);
  await p.shot("desktop-palette-file");
  await p.key("Enter");
  await seen(p, '[data-window-id][aria-label="garden.md"] [data-note-editor]');
  await showsText(p, "crocus bulbs");
});

// One word is what people type. A match on the word itself has to come before apps whose
// description merely holds its letters in that order.
check("one word that is only in a file is enough for Enter to open that file", DESKTOP, async (p) => {
  await saveFiles(p, { "/notes/garden.md": GARDEN });
  await palette(p, "crocus");
  await seen(p, ROW);
  await p.until("the file to be listed", (css) => [...document.querySelectorAll(css)].some((o) => o.textContent.includes("garden.md")), [ROW]);
  const first = await p.run((css) => document.querySelector(css).textContent, PICKED);
  await p.shot("desktop-palette-one-word");
  assert.match(first, /garden\.md/, `Enter would open "${first}"`);
});

check("on a phone the palette shows the app, the file and the window you pick", PHONE, async (p) => {
  await saveFiles(p, { "/notes/garden.md": GARDEN });
  await tap(p, "button", "Got it");
  const board = '.app-surface input[aria-label="Quick add a task in plain words"]', home = 'button[aria-label="Home"]';

  await palette(p, "Task Board", true);
  await tap(p, ROW, "Open Task Board");
  await seen(p, board);
  await p.shot("phone-palette-app");

  await tap(p, home);
  await palette(p, "garden", true);
  await tap(p, ROW, "Open garden.md");
  await seen(p, ".app-surface [data-note-editor]");
  await showsText(p, "crocus bulbs");
  await p.shot("phone-palette-file");

  // The file is in front now, so going to the board has to change what is shown.
  await tap(p, home);
  await palette(p, "Go to Task", true);
  await tap(p, ROW, "Go to Task Board");
  await seen(p, board);
});

/* ── Notes ────────────────────────────────────────────────────────────────── */

const row = (at) => `[data-note-path="${at}"]`;
const shows = (p, text) => p.until(`the editor to hold ${JSON.stringify(text)}`, (t) => document.querySelector("[data-note-editor]")?.value === t, [text]);

check("a note keeps what was typed right before its window was closed", DESKTOP, async (p) => {
  await tap(p, '[data-desktop-icon="d_notes"]');
  await tap(p, "button", "+ New note");
  // Found beforehand, so nothing comes between the last letter and the click.
  const close = await seen(p, '[data-window-id] button[aria-label="Close"]');
  await tap(p, "[data-note-editor]");
  await p.type("the spare key is under the blue pot");
  await p.click(close.x, close.y);
  await p.until("the window to close", () => !document.querySelector("[data-window-id]"));
  await tap(p, '[data-desktop-icon="d_notes"]');
  await tap(p, "[data-note-path]");
  await p.until("the reopened note to show the text", () => document.querySelector("[data-note-editor]")?.value.endsWith("the spare key is under the blue pot"));
  await p.shot("desktop-note-reopened");
});

check("Notes comes back on the same note after minimizing and after a reload", DESKTOP, async (p) => {
  await saveFiles(p, { "/notes/alpha.md": "alpha text", "/notes/beta.md": "beta text" });
  const win = await openApp(p, "notes");
  await tap(p, row("/notes/alpha.md"));
  await shows(p, "alpha text");
  await tap(p, button(win, "Minimize"));
  await tap(p, 'button[title^="Restore "]');
  await shows(p, "alpha text");
  await p.reload();
  await shows(p, "alpha text");
  await seen(p, `${win} [data-note-editor]`);
});

check("an AI edit that arrives after you switched notes changes neither note", DESKTOP, async (p, t) => {
  const trip = "# Trip\n\nPack the tent and then also pack the tent pegs.", shop = "# Shop\n\nEggs, flour.";
  await saveFiles(p, { "/notes/trip.md": trip, "/notes/shop.md": shop });
  const model = await slowModel(p, t, [{ when: "Pack the tent", reply: "# Trip\n\nPack tent and pegs." }]);
  await openApp(p, "notes");
  await tap(p, row("/notes/trip.md"));
  await shows(p, trip);
  await tap(p, "button", "Tighten");
  await model.asked();
  await tap(p, row("/notes/shop.md"));
  await shows(p, shop);
  model.answer();
  await seen(p, "button", "Save the edit as a new file");
  // Longer than the autosave waits, so a wrong write would have happened by now.
  await p.pause(700);
  await shows(p, shop);
  await p.shot("desktop-note-ai-held");
  assert.equal(await file(p, "/notes/shop.md"), shop);
  assert.equal(await file(p, "/notes/trip.md"), trip);
  // The edit is not lost either.
  await tap(p, "button", "Save the edit as a new file");
  await shows(p, "# Trip\n\nPack tent and pegs.");
  assert.equal(await file(p, "/notes/trip.md"), trip);
});

/* ── Files ────────────────────────────────────────────────────────────────── */

check("importing a PDF twice keeps both, and an image downloads as the same bytes", DESKTOP, async (p, t) => {
  const dir = tempDir(t), out = tempDir(t);
  // Bytes that are not text: reading them as text would lose them for good.
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n%"), Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 0x00, 0xff, 0x80]), Buffer.from("\n%%EOF\n")]);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  fs.writeFileSync(path.join(dir, "plan.pdf"), pdf);
  fs.writeFileSync(path.join(dir, "dot.png"), png);
  const win = await openApp(p, "files"), input = `${win} input[type="file"]`;
  await seen(p, `${win} button`, "Import");
  await chooseFiles(p, input, [path.join(dir, "plan.pdf")]);
  await doubleTap(p, `${win} [role="button"]`, "Folder imported");
  await seen(p, `${win} [aria-label="File plan.pdf"]`);
  await chooseFiles(p, input, [path.join(dir, "plan.pdf"), path.join(dir, "dot.png")]);
  await seen(p, `${win} [aria-label="File plan 2.pdf"]`);
  await seen(p, `${win} [aria-label="File plan.pdf"]`);
  await p.shot("desktop-files-imported");

  // A real download, into a folder of this test's own.
  await p.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: out });
  const fetched = async (name) => {
    await tap(p, `${win} [aria-label="File ${name}"]`);
    await seen(p, `${win} .app-aside`);
    await p.until(`${name} to be the file on show`, (css, n) => document.querySelector(css)?.textContent.includes(`/imported/${n}`), [`${win} .app-aside`, name]);
    await tap(p, `${win} .app-aside button`, "Download");
    for (const end = Date.now() + 10_000; Date.now() < end; await p.pause(80)) if (fs.existsSync(path.join(out, name)) && fs.statSync(path.join(out, name)).size) return fs.readFileSync(path.join(out, name));
    throw new Error(`${name} never arrived. The folder holds: ${fs.readdirSync(out).join(", ") || "nothing"}`);
  };
  assert.deepEqual(await fetched("dot.png"), png);
  assert.deepEqual(await fetched("plan.pdf"), pdf);
  assert.deepEqual(await fetched("plan 2.pdf"), pdf);
});

check("opening a file twice brings its window forward instead of opening another", DESKTOP, async (p) => {
  await saveFiles(p, { "/notes/list.md": "one window is enough" });
  const files = await openApp(p, "files"), note = '[data-window-id][aria-label="list.md"]';
  await doubleTap(p, `${files} [role="button"]`, "Folder notes");
  await doubleTap(p, `${files} [aria-label="File list.md"]`);
  await seen(p, `${note} [data-note-editor]`);
  // Files goes in front, over the note, and the file is opened again.
  await tap(p, `${files} .os-titlebar`);
  await doubleTap(p, `${files} [aria-label="File list.md"]`);
  await seen(p, `${note} [data-note-editor]`);
  assert.equal(await p.run((css) => document.querySelectorAll(css).length, note), 1);
  await p.shot("desktop-files-one-window");
});

/* ── Terminal ─────────────────────────────────────────────────────────────── */

check("the terminal does quoted names, Tab, Ctrl+C, pipes, loops and a budget in dollars", DESKTOP, async (p) => {
  await saveFiles(p, { "/letters/ann.txt": "a", "/letters/bob.txt": "b", "/letters/notes.md": "c" });
  const win = await openApp(p, "terminal"), box = `${win} input[aria-label="Terminal command"]`;
  const lines = () => p.run((css) => [...document.querySelectorAll(css)].map((e) => e.textContent), `${win} pre`);
  const busy = () => p.run((css) => document.querySelector(css).readOnly, box);
  const write = async (text) => { await tap(p, box); await p.type(text); };
  /** Press Enter, wait for the prompt, and return what the command printed. */
  const enter = async () => {
    const had = (await lines()).length;
    await p.key("Enter");
    await p.until("the prompt to come back", (css, inp, n) => document.querySelectorAll(css).length > n && !document.querySelector(inp).readOnly, [`${win} pre`, box, had], 5000);
    return (await lines()).slice(had + 1).join("\n").trim();
  };
  const sh = async (line) => { await write(line); return enter(); };

  assert.equal(await sh('echo hi > "/my note.md"'), "");
  await write("cat /my");
  await p.key("Tab");
  await p.until("Tab to complete the name", (css) => /^cat .*my.*note\.md/.test(document.querySelector(css).value), [box]);
  assert.equal(await enter(), "hi");

  await write("sleep 60");
  await p.key("Enter");
  await seen(p, `${win} button`, "Stop");
  assert.equal(await busy(), true);
  await p.key("c", "ctrl");
  await p.until("Ctrl+C to give the prompt back", (css) => !document.querySelector(css).readOnly, [box], 3000);
  assert.equal(await sh("echo still here"), "still here");

  assert.equal(await sh("seq 3 | wc -l"), "3");
  assert.equal(await sh('for f in /letters/*.txt; do echo "found $f"; done'), "found /letters/ann.txt\nfound /letters/bob.txt");
  await sh("budget $5");
  assert.match(await sh("budget"), /of \$5\.00/);
  assert.equal(await p.run(() => window.__aios.stores.settings.getState().ai.budgetUsd), 5);
  await p.shot("desktop-terminal");
});

/* ── Tasks and Calendar ───────────────────────────────────────────────────── */

const QUICK = 'input[aria-label="Quick add a task in plain words"]';

check("a finished weekly task leaves the next one, and today's task is in the calendar", DESKTOP, async (p) => {
  await openApp(p, "tasks");
  const add = async (text) => { await tap(p, QUICK); await p.type(text); await p.key("Enter"); };
  /** The cards called bins in a column: what each says, and its date. */
  const bins = (column) => p.run((name) => {
    const head = [...document.querySelectorAll('input[aria-label="Column name"]')].find((e) => e.value === name);
    return [...head.parentElement.parentElement.querySelectorAll("[data-task-id]")].filter((c) => c.innerText.trim().startsWith("bins"))
      .map((c) => ({ text: c.innerText, due: c.querySelector("[data-due-bucket]")?.textContent ?? null }));
  }, column);

  await add("bins every friday #home");
  await seen(p, "[data-task-id]", "bins");
  const [first] = await bins("To do");
  assert.match(first.text, /Every week/);
  assert.match(first.text, /#home/);
  assert.ok(first.due, "it has a date");

  await tap(p, "[data-task-id]", "bins");
  await tap(p, "button", "Mark done");
  await p.until("a second bins card", () => [...document.querySelectorAll("[data-task-id]")].filter((c) => c.innerText.trim().startsWith("bins")).length === 2);
  const [next] = await bins("To do"), [done] = await bins("Done");
  assert.equal(done?.due, first.due, "the finished one is in Done");
  assert.match(next?.text ?? "", /Every week[\s\S]*#home/);
  assert.notEqual(next.due, first.due, "the next one has a later date");
  await p.shot("desktop-task-repeats");

  await add("water the plants today #home");
  await seen(p, "[data-task-id]", "water the plants");
  const cal = await openApp(p, "calendar");
  await seen(p, `${cal} button[title="water the plants"]`);
  const day = await p.run((css) => document.querySelector(css).parentElement.querySelector("[aria-label]").getAttribute("aria-label"), `${cal} button[title="water the plants"]`);
  const today = await p.run(() => new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }));
  assert.ok(day.startsWith(`${today}, `), `it is on ${today}, not ${day}`);
  await p.shot("desktop-calendar-today");
});

check("an event that went by while Web-AIOS was closed is reported on the next visit", DESKTOP, async (p) => {
  // As it is after being closed for an hour, with an event half an hour ago.
  await p.run(() => {
    const now = Date.now(), start = now - 30 * 60_000;
    const event = { id: "e2e", title: "Dentist", start, end: start + 15 * 60_000, allDay: false, repeat: "none", color: 0, remind: 0 };
    localStorage.setItem("webaios.calendar.v1", JSON.stringify({ state: { events: [event], alarms: [], timers: [], zones: [] }, version: 0 }));
    localStorage.setItem("webaios.calendar.seen", String(now - 60 * 60_000));
  });
  await p.reload();
  await p.until("the notice of what was missed", () => /Missed while you were away[\s\S]*Dentist/.test(document.querySelector("[data-live-toasts]")?.innerText ?? ""));
  await p.shot("desktop-missed-event");
});

/* ── Reset ────────────────────────────────────────────────────────────────── */

check("resetting the look keeps a saved API key and address", DESKTOP, async (p) => {
  const key = "not-a-real-key", base = "http://localhost:9/v1";
  await p.run((k, b) => {
    const s = window.__aios.stores.settings.getState();
    s.setAI("keys", { custom: k }); s.setAI("baseUrls", { custom: b }); s.set("showDesktopIcons", false);
  }, key, base);
  await p.until("the icons to be hidden", () => !document.querySelector("[data-desktop-icon]"));
  const win = await openApp(p, "personalize");
  await tap(p, `${win} button`, "Backup");
  await tap(p, `${win} button`, "Reset to defaults");
  await p.until("the reset to bring the icons back", () => document.querySelectorAll("[data-desktop-icon]").length === 5);
  await p.reload();
  await p.until("the desktop to boot again", () => Boolean(window.__aios?.apps.length));
  const settings = await openApp(p, "settings");
  await seen(p, `${settings} input[aria-label="API key for Custom endpoint"]`);
  const kept = await p.run((css) => {
    const box = document.querySelector(css), card = box.closest(".os-card");
    return { key: box.value, base: [...card.querySelectorAll("input")].find((e) => e !== box)?.value };
  }, `${settings} input[aria-label="API key for Custom endpoint"]`);
  assert.deepEqual(kept, { key, base });
  await p.shot("desktop-reset-keeps-key");
});
