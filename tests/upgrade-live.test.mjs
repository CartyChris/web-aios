/* The first start after an upgrade: the stores of today, opened on what the version of
 * 2026-12-29 saved. The files in fixtures/live-2026-12-29 were written by that version's own code
 * (see its README), so a renamed key, a dropped field or a stricter reader fails here. */
process.env.TZ = "America/New_York"; // the zone the fixtures were made in
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openStores, ts } from "./store-harness.mjs";
import { occurrences } from "../.test-build/recur.js";
import { parseSheetFile, parseDoc, parseDeck, parseDrawing, parseMath, parseBase } from "../.test-build/office/files.js";
import { evaluateWorkbook } from "../.test-build/office/formula.js";
import { shownText } from "../.test-build/office/sheetcell.js";
import { toXlsx, fromXlsx, toOds, fromOds } from "../.test-build/office/sheetio.js";
import { runQuery } from "../.test-build/office/basedb.js";
import { fromJsonl, deriveMessages } from "../.test-build/dsh/session.js";
import { parseCheckpoint, planResume } from "../.test-build/aios-resume.js";
import { readPositions } from "../.test-build/mediactl.js";
import { openBackup } from "../.test-build/backup.js";

const opts = { skip: ts ? false : "TypeScript is not installed" };
const file = (n) => JSON.parse(readFileSync(new URL(`./fixtures/live-2026-12-29/${n}`, import.meta.url), "utf8"));
const filesOf = (entries) => new Map(entries.map((e) => [e.path, e.content]));
const text = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, JSON.stringify(v)]));
const old = file("storage.json"), expected = file("expected.json");
const saved = (key) => old[key].state;
const node = (path) => saved("webaios.vfs.v1").nodes[path].content;
/** Paths in `was` whose value is not the same in `now`. */
const lost = (was, now, at = "") => {
  if (was === null || typeof was !== "object") return Object.is(was, now) ? [] : [at];
  if (now === null || typeof now !== "object" || (Array.isArray(was) && was.length !== now.length)) return [at];
  return Object.keys(was).flatMap((k) => lost(was[k], now[k], at ? `${at}/${k}` : k));
};
const lostFrom = (all, kept) => Object.entries(all).filter(([, v]) => v.state && !("entities" in v)).flatMap(([k, v]) => lost(v.state, kept[k], k)).sort();

test("every store opens on the old data under its old key and version, with everything still in it", opts, () => {
  const app = openStores(text(old));
  assert.deepEqual(app.errors, []);
  assert.deepEqual(lostFrom(old, app.kept()), [
    "webaios.atlas.v1", // now the first mission: next test
    // An all-day event with hours in it is put on its day; it was always shown there.
    "webaios.calendar.v1/events/7/end", "webaios.calendar.v1/events/7/start",
    "webaios.deepwork.v1/plans/0/stages/1/status", // running when the page went: offered again
    // Windows are fitted to the screen, and one on "desktop 0" could not be seen at all.
    "webaios.wm.v1/windows/4/h", "webaios.wm.v1/windows/4/w", "webaios.wm.v1/windows/5/workspace",
  ]);
  const versions = app.versions();
  for (const [k, v] of Object.entries(old)) if (v.state && versions[k] !== undefined) assert.equal(v.version, versions[k], k);
});

test("saving it all and opening it again changes nothing more", opts, () => {
  const first = openStores(text(old)), kept = first.kept(), versions = first.versions();
  const second = openStores(text(Object.fromEntries(Object.entries(kept).map(([k, state]) => [k, { state, version: versions[k] }]))));
  assert.deepEqual(second.errors, []);
  assert.deepEqual(second.kept(), kept);
});

test("the Atlas draft becomes the first mission and the Forge scene opens from its bare form", opts, () => {
  const app = openStores(text(old)), [m, ...rest] = app.state("webaios.atlas.missions.v1").missions, was = saved("webaios.atlas.v1");
  assert.equal(rest.length, 0);
  assert.deepEqual(lost({ question: was.question, sources: was.sources, claims: was.claims, brief: was.brief, updatedAt: was.savedAt }, m), []);
  assert.deepEqual(lost(old["webaios.forge.scene.v1"], app.kept()["webaios.forge.scene.v1"].scene), []);
});

/** Forge3D.tsx of 777787f, `loadScene`, which gives an empty scene when this is not met. */
const oldForgeReads = (raw) => { const parsed = JSON.parse(raw); return Array.isArray(parsed.entities) ? { fx: [], ...parsed } : null; };

test("the version before still finds the Forge scene this one saved, and its own save is read back", opts, () => {
  const KEY = "webaios.forge.scene.v1", app = openStores(text(old)), forge = app.stores[KEY];
  const rename = (name) => (s) => ({ hist: { ...s.hist, present: { ...s.hist.present, name } } });
  forge.setState(rename("New name"));
  app.module("kernel/storage.ts").flushStorage();
  const seen = oldForgeReads(app.disk(KEY));
  assert.equal(seen.name, "New name");
  assert.deepEqual(lost(app.kept()[KEY].scene, seen), []);
  // It writes back everything it read, today's wrapper with it. Its own edit must win.
  const again = openStores({ [KEY]: JSON.stringify({ ...seen, name: "Named by the old version" }) });
  assert.deepEqual(again.errors, []);
  assert.equal(again.state(KEY).hist.present.name, "Named by the old version");
  assert.deepEqual(Object.keys(again.kept()[KEY].scene).sort(), Object.keys(app.kept()[KEY].scene).sort(), "and the wrapper does not become part of the scene");
  // The shape saved between the two still opens.
  assert.equal(openStores({ [KEY]: JSON.stringify({ state: app.kept()[KEY], version: 0 }) }).state(KEY).hist.present.name, "New name");
});

test("very old entries, without the fields added since, open too", opts, () => {
  const was = file("older.json"), app = openStores(text(was));
  assert.deepEqual(app.errors, []);
  assert.deepEqual(lostFrom(was, app.kept()), ["webaios.atlas.v1", "webaios.harness.v1/dods", "webaios.settings.v1/desktopIcons", "webaios.settings.v1/pet"]);
  assert.deepEqual(app.state("webaios.settings.v1").desktopItems.map((d) => d.ref), ["chat", "notes"]);
  assert.deepEqual(app.state("webaios.atlas.missions.v1").missions, []);
});

test("nothing starts by itself on old data: the armed triggers stay what they were, with no automation among them", opts, () => {
  const s = openStores(text(old)).state("webaios.triggers.v1");
  assert.equal(s.armed, true);
  assert.equal(s.triggers.length, 5);
  assert.ok(s.triggers.every((t) => t.action === undefined));
});

test("events fall on the same days and hours as before", opts, () => {
  const { events } = openStores(text(old)).state("webaios.calendar.v1");
  const now = occurrences(events.filter((e) => e.id !== "e8"), Date.parse("2026-10-15T00:00:00-04:00"), Date.parse("2027-03-20T00:00:00-04:00")).map((o) => [o.ev.id, o.start, o.end]);
  const sorted = (l) => l.map(String).sort();
  assert.deepEqual(sorted(now), sorted(expected.occurrences));
});

test("an office file of each kind opens as it was saved, and a sheet shows the same values", () => {
  for (const [name, parse] of [["Letter.wdoc", parseDoc], ["Budget.wsheet", null], ["Talk.wslides", parseDeck], ["Plan.wdraw", parseDrawing], ["Notes.wmath", parseMath], ["Books.wbase", parseBase]]) {
    const was = JSON.parse(node(`/documents/${name}`));
    if (parse) assert.deepEqual(parse(was), was, name);
  }
  const sheet = parseSheetFile(JSON.parse(node("/documents/Budget.wsheet")));
  assert.deepEqual(JSON.parse(JSON.stringify(evaluateWorkbook(sheet.wb).values)), expected.sheets);
  assert.deepEqual(parseSheetFile(JSON.parse(JSON.stringify(sheet))), sheet, "saved again, the apostrophes are not doubled twice");
  assert.deepEqual(lost(JSON.parse(node("/documents/Budget.wsheet")).formats, sheet.formats), []);
});

test("dates that were text in an old sheet stay text, so every formula over them answers as it did", () => {
  const cells = {
    A1: "2026-01-02", A2: "2026-01-10", A3: " 2026-02-03 ", A4: "9:30", A5: "2026-03-04 10:30", A6: "2026-01-02", D1: "2026-01-05", D2: "2026-02-30", D3: "1/2/2026", D4: "5%", D5: "true",
    B1: "1", B2: "2", B3: "3", B4: "4", B5: "5", B6: "6",
  };
  // What the engine of 777787f gave for each.
  const was = {
    "=A1": "2026-01-02", "=A3": " 2026-02-03 ", "=LEFT(A1,7)": "2026-01", '=A1="2026-01-02"': true, "=A1=DATE(2026,1,2)": false, "=A1<A2": true, '=A5&"x"': "2026-03-04 10:30x", "=ISTEXT(A4)": true,
    '=VLOOKUP("2026-01-10",A1:B6,2,FALSE)': 2, "=MATCH(D1,A1:A3,1)": 1, '=XLOOKUP("9:30",A1:A6,B1:B6)': 4,
    '=COUNTIF(A1:A6,"2026-01*")': 3, '=COUNTIF(A1:A6,"2026-01-02")': 2, '=COUNTIF(A1:A6,"<>2026-01-02")': 4,
    '=COUNTIF(A1:A2,">=2026-01-03")': 1, '=SUMIF(A1:A2,"<"&D1,B1:B2)': 1, '=COUNTIF(A5:A6,"<=2026-01-02")': 1,
    "=SUM(A1:A6)": 0, "=COUNT(A1:A6)": 0, "=COUNT(A1,A2)": 0, "=COUNTA(A1:A6)": 6, "=D4*2": 0.1, "=D5": true, "=D2": "2026-02-30", "=D3": "1/2/2026",
  };
  const fs = Object.keys(was), at = (i) => `H${i + 1}`;
  const file = { wb: { sheets: [{ name: "S", cells: { ...cells, ...Object.fromEntries(fs.map((f, i) => [at(i), f])) } }] }, formats: {}, colWidths: {} };
  const now = parseSheetFile(file), values = evaluateWorkbook(now.wb).values.S;
  assert.deepEqual(Object.fromEntries(fs.map((f, i) => [f, values[at(i)]])), was);
  assert.deepEqual(["A1", "D2", "B1", "D4"].map((a) => now.wb.sheets[0].cells[a]), ["'2026-01-02", "2026-02-30", "1", "5%"], "only what would be read differently is marked");
  assert.equal(shownText(values.A1, undefined), "2026-01-02", "shown without the mark");
  assert.deepEqual(parseSheetFile(JSON.parse(JSON.stringify(now))), now, "marked once");
  assert.equal(parseSheetFile({ ...file, v: 2 }).wb.sheets[0].cells.A1, "2026-01-02", "a date typed in this version is a date");
  for (const back of [fromXlsx(filesOf(toXlsx(now.wb, { S: values }))), fromOds(filesOf(toOds(now.wb, { S: values })))]) assert.equal(back.sheets[0].cells.A1, "'2026-01-02");
});

test("a date in text works in date functions and sums, as in Excel", () => {
  const { S } = evaluateWorkbook({ sheets: [{ name: "S", cells: { A1: "'2026-01-02", A2: "'2026-01-10", B1: '=YEAR("2026-01-02")', B2: "=A2-A1", B3: "=A1+1", B4: "=MONTH(A2)" } }] }).values;
  assert.deepEqual([S.B1, S.B2, S.B3, S.B4], [2026, 8, 46025, 1]);
});

test("saved Base queries still run and answer the same", () => {
  const db = parseBase(JSON.parse(node("/documents/Books.wbase")));
  assert.deepEqual(db.queries.map((q) => { const { columns, rows } = runQuery(db.tables, q.sql); return { name: q.name, columns, rows }; }), expected.queries);
});

test("a harness session, a run that was cut off, and media positions are read", () => {
  const { meta, events } = fromJsonl(node("/dsh/sessions/s1.jsonl"));
  assert.deepEqual([meta.id, events.length], ["s1", 8]);
  assert.equal(deriveMessages(events).messages.at(-1).content, "One note.");
  const cp = old["webaios.aioschat.run.v1"], read = parseCheckpoint(cp, cp.savedAt + 60_000);
  assert.deepEqual(lost(cp, read), []);
  assert.equal(planResume(read, () => true, 30).step, 2);
  assert.deepEqual({ ...readPositions(JSON.stringify(old["webaios.media.resume.v1"])) }, old["webaios.media.resume.v1"]);
});

test("a full backup downloaded from the old version still restores", () => {
  const r = openBackup(JSON.stringify(file("backup.json")));
  assert.equal(r.ok, true);
  assert.deepEqual(lost(saved("webaios.vfs.v1").nodes, r.backup.stores["webaios.vfs.v1"].state.nodes), []);
  assert.equal(r.backup.stores["webaios.settings.v1"].state.dockPosition, "left");
});

test("a shortcut the person chose is not taken over by a new one that comes with the same keys", opts, () => {
  const app = openStores(text(old)), { keybinds } = app.state("webaios.settings.v1");
  assert.equal(keybinds["launcher.open"], "mod+shift+f");
  assert.equal(keybinds["find.open"], "");
  assert.equal(openStores({}).state("webaios.settings.v1").keybinds["find.open"], "mod+shift+f");
});
