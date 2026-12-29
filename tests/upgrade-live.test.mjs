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
import { runQuery } from "../.test-build/office/basedb.js";
import { fromJsonl, deriveMessages } from "../.test-build/dsh/session.js";
import { parseCheckpoint, planResume } from "../.test-build/aios-resume.js";
import { readPositions } from "../.test-build/mediactl.js";
import { openBackup } from "../.test-build/backup.js";

const opts = { skip: ts ? false : "TypeScript is not installed" };
const file = (n) => JSON.parse(readFileSync(new URL(`./fixtures/live-2026-12-29/${n}`, import.meta.url), "utf8"));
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
