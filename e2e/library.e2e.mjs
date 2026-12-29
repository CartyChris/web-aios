// The things a person keeps: a backup, work open in two tabs, browser tabs, a picture, games and
// beats. Each check makes something with real input, goes away or reloads, and looks for it again.
import assert from "node:assert/strict";
import { ORIGIN, closeAll, giveFile, leaveBehind, openApp, openTab, reads, reload, reloading, savedBy, shows, start, tap } from "./library-helpers.mjs";
import { test } from "./report.mjs";

const TIME = { timeout: 120_000 };
const noErrors = (p) => assert.deepEqual([...p.errors, ...p.net.errors], [], "no page errors");
const stored = (state) => ({ state, version: 0 });

/* ── 1. Backup ───────────────────────────────────────────────────────────── */

// Put together here, so that no scan of this repository takes them for real ones.
const KEY = ["sk", "test", "A1b2C3d4E5".repeat(4)].join("-"), TOKEN = "e2eBridge".concat("0123456789abcdef");

test("a full backup leaves the keys out, brings the rest back, and can be undone", TIME, async (t) => {
  const now = Date.now(), today = new Date().setHours(0, 0, 0, 0);
  const { p } = await start(t, { saved: {
    "webaios.chat.v1": stored({
      threads: [{ id: "t_e2e", title: "Harbour chat", personaId: "default", createdAt: now, updatedAt: now, turns: [
        { id: "u1", role: "user", content: "Harbour question", ts: now }, { id: "a1", role: "assistant", content: "Harbour answer", ts: now }] }],
      activeId: "t_e2e", personas: [],
    }),
    "webaios.tasks.v1": stored({ tasks: [{ id: "task_e2e", title: "Harbour task", notes: "", column: "todo", priority: "med", createdAt: now, tags: [] }] }),
    "webaios.calendar.v1": stored({ events: [{ id: "ev_e2e", title: "Harbour event", start: today, end: today, allDay: true, repeat: "none", color: 0, remind: null }], alarms: [], timers: [], zones: [] }),
    // Nothing listens there, and the watcher refuses the request in any case.
    "webaios.bridge.v1": stored({ base: "http://127.0.0.1:9", token: TOKEN }),
  } });
  await p.run(() => {
    window.__aios.stores.vfs.getState().write("/notes/e2e-backup.md", "Harbour note");
    window.__aios.stores.settings.getState().setAI("systemPrompt", "Harbour prompt");
  });
  const atlas = await openApp(p, "atlas");
  await tap(p, atlas, "textarea", "Research question");
  await p.type("Harbour mission");
  await shows(p, atlas, "Harbour mission");
  await closeAll(p);
  const settings = await openApp(p, "settings");
  await tap(p, settings, "input", "API key for OpenAI");
  await p.type(KEY);
  await shows(p, settings, "key set");
  await tap(p, settings, "button", "Storage");
  const file = await savedBy(p, () => tap(p, settings, "button", "Download full backup"));

  assert.match(file.name, /^web-aios-backup-.*\.json$/);
  assert.ok(!file.text.includes(KEY), "the provider key is nowhere in the backup");
  assert.ok(!file.text.includes(TOKEN), "the token of the bridge is nowhere in the backup");
  for (const x of ["Harbour chat", "Harbour answer", "Harbour task", "Harbour event", "Harbour note", "Harbour prompt"]) assert.ok(file.text.includes(x), `the backup holds "${x}"`);

  const everythingSays = async (word) => {
    await reads(p, "chat", {}, `${word} answer`);
    await reads(p, "tasks", {}, `${word} task`);
    await reads(p, "calendar", {}, `${word} event`);
    await reads(p, "notes", { path: "/notes/e2e-backup.md" }, `${word} note`);
    await reads(p, "settings", { tab: "ai" }, `${word} prompt`);
  };
  const keysAreStillHere = async () => {
    await reads(p, "settings", { tab: "providers" }, KEY);
    assert.ok(await p.run((x) => localStorage.getItem("webaios.bridge.v1").includes(x), TOKEN), "this browser is still paired");
  };
  await leaveBehind(p, () => {
    for (const k of Object.keys(localStorage)) if (k.startsWith("webaios.")) localStorage.setItem(k, localStorage.getItem(k).replaceAll("Harbour", "Quarry"));
  });
  await everythingSays("Quarry");

  const restore = async () => {
    await closeAll(p);
    const w = await openApp(p, "settings", { tab: "storage" });
    await giveFile(t, p, `${w} [data-restore-backup] input`, file.name, file.text);
    for (const part of ["Notes and files", "Chats", "Tasks", "Calendar, alarms and timers", "Settings"]) await shows(p, `${w} [data-restore-choice]`, part);
    await p.shot("library-restore-choice");
    await tap(p, w, "[data-restore-choice] button", "Replace *");
    await shows(p, "[data-restore-done]", "Backup restored");
    assert.ok(await p.run(() => localStorage.getItem("webaios.tasks.v1").includes("Harbour task")), "the backup is in place while Undo is offered");
  };
  await restore();
  await p.shot("library-restore-done");
  await reloading(p, () => tap(p, "[data-restore-done]", "button", "Undo restore"));
  await everythingSays("Quarry");
  await keysAreStillHere();

  await restore();
  await reloading(p, () => tap(p, "[data-restore-done]", "button", "Reload"));
  await everythingSays("Harbour");
  await keysAreStillHere();

  await t.test("the Atlas mission is in the backup and comes back too", async () => {
    assert.ok(file.text.includes("Harbour mission"), "the backup holds the mission");
    await reads(p, "atlas", {}, "Harbour mission");
  });
  noErrors(p);
});

/* ── 2. Two tabs ─────────────────────────────────────────────────────────── */

/** Two tabs that both hold the same copy before either changes it. `act` gets the tab in front. */
async function twoTabs(t, saved) {
  const { b, p: one } = await start(t, { saved, focus: false }), two = await openTab(b, { focus: false });
  const front = async (p, act) => {
    await p.send("Page.bringToFront");
    await p.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    // Off again afterwards: a tab in the background has to know that it is hidden.
    try { return await act(p); } finally { await p.send("Emulation.setFocusEmulationEnabled", { enabled: false }); }
  };
  return { one, two, front };
}

test("two tabs that change two Atlas missions keep both changes", TIME, async (t) => {
  const mission = (id, question) => ({ id, name: "", question, sources: [], claims: [], brief: "", createdAt: 1, updatedAt: 1 });
  const { one, two, front } = await twoTabs(t, { "webaios.atlas.missions.v1": stored({ missions: [mission("m1", "First"), mission("m2", "Second")] }) });
  const [w1, w2] = [await openApp(one, "atlas", { mission: "m1" }), await openApp(two, "atlas", { mission: "m2" })];
  await shows(one, w1, "First"); await shows(two, w2, "Second");
  const add = (w, words) => async (p) => { await tap(p, w, "textarea", "Research question"); await p.type(words); await shows(p, w, words); };
  await front(one, add(w1, " alpha")); await front(two, add(w2, " beta"));
  for (const p of [one, two]) await front(p, async () => {
    await reload(p);
    await reads(p, "atlas", { mission: "m1" }, "alpha");
    await reads(p, "atlas", { mission: "m2" }, "beta");
  });
  noErrors(one); noErrors(two);
});

test("two tabs that each place a 3D object keep both", TIME, async (t) => {
  const { one, two, front } = await twoTabs(t);
  const [w1, w2] = [await openApp(one, "forge3d"), await openApp(two, "forge3d")];
  const place = (w, name) => async (p) => {
    await tap(p, w, "button", "Scene");
    await tap(p, w, `button[title="Place ${name}"]`);
    await p.until(`${name} to be listed`, (s, n) => !!document.querySelector(`${s} [aria-label="Delete ${n}"]`), [w, name]);
  };
  await front(one, place(w1, "Barrel")); await front(two, place(w2, "Low Poly Tree"));
  for (const p of [one, two]) await front(p, async () => {
    await reload(p);
    await closeAll(p);
    const w = await openApp(p, "forge3d");
    await tap(p, w, "button", "Scene");
    await p.until("both objects to be in the scene", (s) => ["Barrel", "Low Poly Tree"].every((n) => document.querySelectorAll(`${s} [aria-label="Delete ${n}"]`).length === 1), [w]);
    await p.shot("library-forge-two-tabs");
  });
  noErrors(one); noErrors(two);
});

test("two tabs that change two notes keep both changes", TIME, async (t) => {
  const { one, two, front } = await twoTabs(t);
  await front(one, () => one.run(() => { for (const n of ["one", "two"]) window.__aios.stores.vfs.getState().write(`/notes/${n}.md`, `Note ${n}`); }));
  await two.until("the other tab to have both notes", () => ["one", "two"].every((n) => window.__aios.stores.vfs.getState().read(`/notes/${n}.md`)));
  const [w1, w2] = [await openApp(one, "notes", { path: "/notes/one.md" }), await openApp(two, "notes", { path: "/notes/two.md" })];
  await shows(one, w1, "Note one"); await shows(two, w2, "Note two");
  const add = (w, words) => async (p) => { await tap(p, w, "textarea", "Note text"); await p.type(words); await shows(p, w, words); };
  await front(one, add(w1, " alpha")); await front(two, add(w2, " beta"));
  for (const p of [one, two]) await front(p, async () => {
    await reload(p);
    await reads(p, "notes", { path: "/notes/one.md" }, "alpha");
    await reads(p, "notes", { path: "/notes/two.md" }, "beta");
  });
  noErrors(one); noErrors(two);
});

/* ── 3. Browser ──────────────────────────────────────────────────────────── */

test("browser tabs come back after a reload, and a cloud tab starts nothing by itself", TIME, async (t) => {
  const { p } = await start(t), w = await openApp(p, "browser");
  const pages = ["/icon-512.png", "/manifest.webmanifest", "/icon-192.png"].map((x) => ORIGIN + x);
  const strip = () => p.run((s) => [...document.querySelectorAll(`${s} [aria-label="Browser tabs"] [role=tab]`)].map((x) => [x.title, x.getAttribute("aria-selected") === "true"]), w);
  const inFront = (url) => p.until(`${url} to be the open tab`, (s, u) => document.querySelector(`${s} [role=tab][aria-selected="true"]`)?.title === u, [w, url]);
  const onScreen = (url) => p.until(`${url} to be shown`, (s, u) => {
    const f = [...document.querySelectorAll(`${s} iframe[data-browser-frame="frame"]`)].find((x) => x.src === u);
    return !!f && getComputedStyle(f).visibility === "visible" && document.querySelector(`${s} [aria-label="Address"]`).value === u;
  }, [w, url]);
  for (const [i, url] of pages.entries()) {
    if (i) await tap(p, w, "button", "New tab");
    await inFront("New tab");
    // "auto" would ask the server to look at the address first, and that refuses its own.
    await tap(p, w, "[aria-label='Browsing mode'] button", "frame");
    await tap(p, w, "input", "Address");
    await p.type(url); await p.key("Enter");
    await onScreen(url);
  }
  await tap(p, w, `[role=tab][title="${pages[1]}"]`);
  await onScreen(pages[1]);
  const before = pages.map((url, i) => [url, i === 1]);
  assert.deepEqual(await strip(), before);

  await reload(p);
  await onScreen(pages[1]);
  assert.deepEqual(await strip(), before, "the same three tabs, with the same one open");
  await p.shot("library-browser-tabs");
  for (const url of [pages[0], pages[2]]) { await tap(p, w, `[role=tab][title="${url}"]`); await onScreen(url); }

  // The middle tab as an earlier visit would have left it: open, in cloud mode.
  await leaveBehind(p, () => {
    const k = "webaios.browsertabs.v1", all = JSON.parse(localStorage.getItem(k)), [win] = Object.values(all.state.windows), tab = win.tabs[1];
    win.active = 1; tab.mode = "cloud"; tab.entries[tab.index].view = "cloud";
    localStorage.setItem(k, JSON.stringify(all));
  });
  await inFront(pages[1]);
  await shows(p, w, "Cloud mode needs a Steel API key");
  await p.run(() => { const s = window.__aios.stores.settings.getState(); s.setAI("keys", { ...s.ai.keys, steel: "not-a-key" }); });
  await shows(p, w, "Cloud session stopped");
  // Away and back is no reason to start one either.
  await tap(p, w, `[role=tab][title="${pages[0]}"]`); await onScreen(pages[0]);
  await tap(p, w, `[role=tab][title="${pages[1]}"]`); await inFront(pages[1]);
  await p.until("Reconnect to be offered", (s) => [...document.querySelectorAll(`${s} button`)].some((x) => x.textContent.trim() === "Reconnect"), [w]);
  await p.pause(800);
  await p.shot("library-browser-cloud");
  assert.ok(p.net.requests.includes(pages[1]), "requests of framed pages are recorded");
  assert.deepEqual(p.net.requests.filter((u) => u.includes("/api/cloudbrowser")), [], "no paid session was started");
  noErrors(p);
});

/* ── 4. Paint ────────────────────────────────────────────────────────────── */

test("a painting survives undo, a reload and a trip through Files", TIME, async (t) => {
  const { p } = await start(t), w = await openApp(p, "paint");
  const look = (s) => {
    const c = document.querySelector(`${s} canvas[aria-label="Painting"]`);
    if (!c) return null;
    const d = new Uint32Array(c.getContext("2d").getImageData(0, 0, c.width, c.height).data.buffer);
    let hash = 2166136261, ink = 0;
    for (const x of d) { hash = Math.imul(hash ^ x, 16777619) >>> 0; if (x !== 0xffffffff) ink++; }
    return { hash, ink };
  };
  const until = (label, ok) => p.until(label, `(() => { const x = (${look})(${JSON.stringify(w)}); return x && (${ok}) ? x : null; })()`);
  const at = (fx, fy) => p.until("the canvas to have a size", (s, x, y) => {
    const r = document.querySelector(`${s} canvas[aria-label="Painting"]`).getBoundingClientRect();
    return r.width > 200 && { x: r.x + r.width * x, y: r.y + r.height * y };
  }, [w, fx, fy]);
  const blank = await until("a white canvas", "x.ink === 0");
  await p.pause(400); // the window glides to its full size
  const [a, z] = [await at(0.2, 0.2), await at(0.7, 0.5)];
  await p.drag(a.x, a.y, z.x, z.y);
  const stroke = await until("a stroke on the canvas", "x.ink > 1000");
  await tap(p, w, "button", "Undo");
  await until("Undo to take the stroke away", `x.hash === ${blank.hash}`);
  await tap(p, w, "button", "Redo");
  await until("Redo to bring the same stroke back", `x.hash === ${stroke.hash}`);
  await tap(p, w, "button", "Text");
  const words = await at(0.2, 0.75);
  await p.click(words.x, words.y);
  await p.until("the box to type in", (s) => document.activeElement === document.querySelector(`${s} [aria-label="Text to add"]`), [w]);
  await p.type("Harbour"); await p.key("Enter");
  const done = await until("the words on the canvas", `x.ink > ${stroke.ink}`);
  await p.shot("library-paint");
  await p.pause(1000); // it is saved half a second after the last change

  await reload(p);
  await until("the same picture after a reload", `x.hash === ${done.hash}`);
  await tap(p, w, "button", "Save to Files");
  await p.until("the picture to be in Files", () => window.__aios.stores.vfs.getState().read("/pictures/painting.png")?.content.startsWith("data:image/png"));
  await tap(p, w, "button", "New");
  await until("New to give a white canvas", `x.hash === ${blank.hash}`);
  await tap(p, w, "button", "Open");
  await tap(p, w, "[aria-label='Pictures to open'] button", "/pictures/painting.png");
  await until("the same picture from Files", `x.hash === ${done.hash}`);
  noErrors(p);
});

/* ── 5. Chess ────────────────────────────────────────────────────────────── */

test("chess: play, step back, save as PGN, and undo while choosing a promotion", TIME, async (t) => {
  const game = (line) => ({ "webaios.chess.v1": stored({ line, side: "two", level: 1 }) });
  const { p } = await start(t, { saved: game([]) }), w = await openApp(p, "chess"), board = `${w} [aria-label="Chess board"]`;
  const square = (at, what) => p.until(`${at} to be "${what}"`, (b, s, x) => document.querySelector(`${b} button[aria-label^="${s}"]`)?.getAttribute("aria-label") === x, [board, at, `${at}${what && `, ${what}`}`]);
  const plies = (n) => p.until(`the game to have ${n} half moves`, (b, x) => document.querySelector(b)?.dataset.chess === x, [board, String(n)]);
  const move = async (from, to) => {
    await tap(p, board, `button[aria-label^="${from}"]`);
    await p.until(`${to} to be offered`, (b, s) => document.querySelector(`${b} button[aria-label^="${s}"]`)?.getAttribute("aria-label").endsWith("can move here"), [board, to]);
    await tap(p, board, `button[aria-label^="${to}"]`);
  };
  await move("e2", "e4"); await square("e4", "white pawn"); await square("e2", "");
  await move("e7", "e5"); await square("e5", "black pawn"); await shows(p, w, "White to move");

  await tap(p, w, "button", "One move back");
  await shows(p, w, "Looking back, move 1"); await square("e7", "black pawn"); await square("e5", "");
  await tap(p, w, "button", "One move back");
  await shows(p, w, "Looking back, the start"); await square("e2", "white pawn");
  await tap(p, w, "button", "One move forward"); await square("e4", "white pawn"); await square("e7", "black pawn");
  await tap(p, w, "button", "One move forward"); await square("e5", "black pawn"); await shows(p, w, "White to move");
  const pgn = await savedBy(p, () => tap(p, w, "button", "Save"));
  assert.equal(pgn.name, "chess-game.pgn");
  assert.match(pgn.text, /\n1\. e4 e5 \*\n$/);

  // White's pawn on h7 can take the knight on g8 and become another piece.
  await leaveBehind(p, (all) => { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, JSON.stringify(v)); },
    game(["h2h4", "g7g5", "h4g5", "h7h6", "g5h6", "a7a6", "h6h7", "a6a5"]));
  const picker = (there) => p.until(there ? "the promotion picker" : "the picker to close", (s, x) => !!document.querySelector(`${s} [aria-label="Promote to"]`) === x, [w, there]);
  await plies(8);
  await move("h7", "g8"); await picker(true);
  await p.shot("library-chess-promotion");
  await tap(p, w, "button", "Undo");
  await picker(false); await plies(7);
  await square("h7", "white pawn"); await square("g8", "black knight"); await square("a6", "black pawn"); await shows(p, w, "Black to move");
  // A game with an illegal move in it is thrown away when it is loaded.
  await reload(p); await plies(7);
  await move("a6", "a5"); await plies(8);
  await move("h7", "g8"); await picker(true);
  await tap(p, w, "[aria-label='Promote to'] button", "queen");
  await plies(9); await square("g8", "white queen");
  noErrors(p);
});

/* ── 6. Solitaire ────────────────────────────────────────────────────────── */

test("solitaire goes on where it was after a reload", TIME, async (t) => {
  const { p } = await start(t), w = await openApp(p, "solitaire");
  // Every card, the hidden ones too: where it lies in its pile and whether it is face up.
  const table = () => p.run((s) => [...document.querySelectorAll(`${s} [data-card]`)].map((c) => [c.dataset.card, c.getAttribute("aria-label"), c.style.zIndex]), w);
  const moves = (n) => p.until(`${n} moves to be counted`, (s, x) => document.querySelector(`${s} [data-solitaire]`)?.dataset.moves === x && document.querySelectorAll(`${s} [data-card]`).length === 52, [w, String(n)]);
  await moves(0);
  const dealt = await table();
  for (let i = 1; i <= 3; i++) { await tap(p, w, "button", "Stock, *"); await moves(i); }
  const played = await table();
  assert.notDeepEqual(played, dealt, "cards were turned over");
  await p.shot("library-solitaire");
  await reload(p); await moves(3);
  assert.deepEqual(await table(), played, "the same cards in the same places");
  for (let i = 2; i >= 0; i--) { await tap(p, w, "button", "Undo"); await moves(i); }
  assert.deepEqual(await table(), dealt, "undo still reaches back to the deal");
  noErrors(p);
});

/* ── 7. Beats ────────────────────────────────────────────────────────────── */

test("a beat saved to a file comes back from it", TIME, async (t) => {
  const { p } = await start(t), w = await openApp(p, "beats");
  const pattern = () => p.run((s) => [document.querySelector(`${s} [aria-label="Beat name"]`)?.value, ...[...document.querySelectorAll(`${s} [data-track][data-step]`)].map((x) => x.getAttribute("aria-label"))], w);
  await p.until("the grid", (s) => document.querySelectorAll(`${s} [data-track][data-step]`).length === 128, [w]);
  const first = await pattern();
  for (const [track, step] of [[1, 0], [4, 3], [7, 15]]) {
    const cell = `[data-track="${track}"][data-step="${step}"]`, was = await p.run((s) => document.querySelector(s).ariaPressed, `${w} ${cell}`);
    await tap(p, w, cell);
    await p.until("the step to change", (s, x) => document.querySelector(s).ariaPressed !== x, [`${w} ${cell}`, was]);
  }
  const made = await pattern();
  assert.equal(made.filter((x, i) => x !== first[i]).length, 3, "three steps were changed");
  const file = await savedBy(p, () => tap(p, w, "button", "Export"));
  assert.match(file.name, /\.beat\.json$/);
  await tap(p, w, "button", "Clear");
  await p.until("an empty grid", (s) => !document.querySelector(`${s} [data-step][aria-pressed="true"]`), [w]);
  await giveFile(t, p, `${w} [aria-label="Beats file to open"]`, file.name, file.text);
  await p.until("steps in the grid again", (s) => !!document.querySelector(`${s} [data-step][aria-pressed="true"]`), [w]);
  assert.deepEqual(await pattern(), made, "the same beat, by the same name");
  await p.shot("library-beats");
  noErrors(p);
});

/* ── 8. Games and framed apps ────────────────────────────────────────────── */

test("every game in the arcade draws a board and answers", TIME, async (t) => {
  const { p } = await start(t), w = await openApp(p, "arcade");
  for (const name of ["Snake", "Breakout"]) {
    await tap(p, w, "button", name);
    await p.until(`${name} to be drawn`, (s) => {
      const c = document.querySelector(s);
      return !!c?.width && new Set(new Uint32Array(c.getContext("2d").getImageData(0, 0, c.width, c.height).data.buffer)).size > 2;
    }, [`${w} canvas[aria-label="${name} board"]`]);
    await p.shot(`library-arcade-${name.toLowerCase()}`);
  }
  await tap(p, w, "button", "2048");
  const tiles = `${w} [aria-label="2048"] [class*="aspect-square"] > div`;
  const sum = () => p.run((s) => [...document.querySelectorAll(s)].reduce((n, x) => n + Number(x.textContent), 0), tiles);
  await p.until("sixteen places", (s) => document.querySelectorAll(s).length === 16, [tiles]);
  const dealt = await sum();
  for (const key of ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]) await p.key(key);
  await p.until("new tiles", (s, was) => [...document.querySelectorAll(s)].reduce((n, x) => n + Number(x.textContent), 0) > was, [tiles, dealt]);
  await tap(p, w, "button", "Minesweeper");
  await tap(p, w, "button", "Square 6, 6");
  await p.until("the square to open", (s) => !!document.querySelector(`${s} [aria-label^="Square 6, 6, "]`), [w]);
  await tap(p, w, "button", "Secrets");
  await shows(p, w, "found");
  noErrors(p);
});

test("a paused sudoku takes no digits", TIME, async (t) => {
  const { p } = await start(t), w = await openApp(p, "sudoku"), grid = `${w} [aria-label="Sudoku grid"]`;
  const place = await p.until("an empty place", (g) => [...document.querySelectorAll(`${g} button`)].map((x) => x.getAttribute("aria-label")).find((x) => x.endsWith(", empty"))?.replace(/empty$/, ""), [grid]);
  const label = () => p.run((g, x) => document.querySelector(`${g} [aria-label^="${x}"]`).getAttribute("aria-label"), grid, place);
  const holds = (d) => p.until(`"${place}" to hold ${d}`, (g, x) => !!document.querySelector(`${g} [aria-label^="${x}"]`), [grid, place + d]);
  const paused = (yes) => p.until(yes ? "the pause" : "the game to go on", (s, x) => !!document.querySelector(`${s} [aria-label="Paused. Resume"]`) === x, [w, yes]);
  await paused(false);
  await tap(p, grid, `[aria-label^="${place}"]`);
  await p.key("1"); await holds(1);
  await tap(p, w, "button", "Pause"); await paused(true);
  const was = await label();
  await p.key("2"); await p.key("Backspace"); await p.pause(300);
  assert.equal(await label(), was, "nothing was written while paused");
  await p.shot("library-sudoku-paused");
  await p.key("p"); await paused(false);
  await p.key("2"); await holds(2);
  noErrors(p);
});

test("the framed apps start without page errors", { timeout: 150_000 }, async (t) => {
  const { p } = await start(t);
  const seen = (e) => { const r = e?.getBoundingClientRect(); return !!r && r.width > 0 && r.height > 0; };
  // Something only the app's own code makes, so a page whose script never ran does not pass.
  const FRAMED = [
    ["drive", "Claude Drive", (seen) => { const h = document.querySelector("#content h1"); return seen(h) && h.innerText === "Welcome to Drive"; }],
    ["frameforge", "FrameForge", (seen) => document.querySelectorAll("#capabilityList .capability").length > 0 && seen(document.querySelector("#uploadZone"))],
    ["city", "City Shooter", (seen) => !seen(document.querySelector("#loading")) && seen(document.querySelector("#startBtn"))],
    ["nexus", "NEXUS", (seen) => seen(document.querySelector("#world-list")) && document.querySelector("#view").width !== 300],
  ];
  const bad = [];
  for (const [id, title, ready] of FRAMED) {
    const before = p.net.errors.length, w = await openApp(p, id);
    const wait = async (label, fn, ms = 30_000) => {
      const end = Date.now() + ms;
      while (!(await p.net.inside(title, `() => (${fn})(${seen})`))) { if (Date.now() > end) throw new Error(`Never happened: ${label}`); await p.pause(150); }
    };
    try {
      await wait(`${title} to start`, ready);
      if (id === "nexus") {
        // Its first page is mostly plain HTML: a world that opens shows that the program runs.
        const at = await p.net.inside(title, () => { const r = document.querySelector('.wl[data-id="1"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
        const frame = await p.run((s) => { const r = document.querySelector(`${s} iframe`).getBoundingClientRect(); return { x: r.x, y: r.y }; }, w);
        // Drawn by the processor on a test machine, it can still be busy when the first press comes.
        for (let press = 1; ; press++) {
          await p.click(frame.x + at.x, frame.y + at.y);
          try { await wait("the first world to open", (seen) => seen(document.querySelector("#tools")), 12_000); break; } catch (e) { if (press === 3) throw e; }
        }
      }
    } catch (e) { bad.push(`${id}: ${e.message}`); }
    await p.shot(`library-framed-${id}`);
    for (const e of p.net.errors.slice(before)) bad.push(`${id}: ${e}`);
    await closeAll(p);
  }
  assert.deepEqual([...bad, ...p.errors], []);
});
