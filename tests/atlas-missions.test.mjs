/* Atlas missions: one window or tab must never cost another its work, and a citation must keep
 * pointing at the page it was made from. */
import test from "node:test";
import assert from "node:assert/strict";
import { mergeTabs } from "../.test-build/follow-tabs.js";
import {
  readMissions, missionsFromDraft, storedMissions, nextSourceId, blankMission, editMission, ensureMission, insertMission, copyOf, missionToOpen,
  missionTitle, claimsFrom, missionNote, FIRST_MISSION, MAX_MISSIONS, STORED_SOURCE_CHARS, STORED_TEXT_TOTAL, TRIMMED_SOURCE_CHARS,
} from "../.test-build/atlas-missions.js";

const src = (id, extra = {}) => ({ id, url: `https://${id.toLowerCase()}.test/`, title: `Title ${id}`, text: "words", host: `${id.toLowerCase()}.test`, fetchedAt: 86_400_000, trust: "unknown", bytes: 5, ...extra });
const mission = (id, extra = {}) => ({ ...blankMission(id, 1), ...extra });
const claim = (id, text, ...sourceIds) => ({ id, text, sourceIds, confidence: "single-source" });

test("two tabs on different missions: neither touches the other's; on the same one, each field's change stays", () => {
  const base = [mission("a", { question: "A" }), mission("b", { question: "B" })];
  const mine = editMission(base, "a", 2, () => ({ question: "A2" })), theirs = editMission(base, "b", 3, () => ({ brief: "written" }));
  assert.equal(mine[1], base[1]);
  assert.deepEqual(mergeTabs(base, mine, theirs).map((m) => [m.id, m.question, m.brief]), [["a", "A2", ""], ["b", "B", "written"]]);
  const other = editMission(base, "a", 4, (m) => ({ sources: [...m.sources, src("S1")] }));
  const both = mergeTabs(base, mine, other)[0];
  assert.deepEqual([both.question, both.sources.map((s) => s.id)], ["A2", ["S1"]]);
  assert.deepEqual(mergeTabs(base, base.slice(1), mine).map((m) => m.id), ["b"], "a deleted mission stays deleted");
});

test("the draft of the earlier version becomes the first mission, with the same id in every tab", () => {
  const draft = JSON.stringify({ state: { question: "Why?", sources: [src("S1")], claims: [claim("c1", "It is.", "S1")], brief: "Because [S1].", savedAt: 77 }, version: 0 });
  const [m] = missionsFromDraft(draft);
  assert.deepEqual([m.id, m.question, m.sources[0].url, m.claims[0].text, m.brief, m.createdAt, m.updatedAt], [FIRST_MISSION, "Why?", "https://s1.test/", "It is.", "Because [S1].", 77, 77]);
  for (const none of [null, "", "{oops", "null", '{"state":7}', JSON.stringify({ state: { question: "", sources: [], claims: [], brief: "", savedAt: 5 } })]) assert.deepEqual(missionsFromDraft(none), []);
});

test("a source removed and another added: the new one never takes over the old one's citations", () => {
  const m = mission("a", { sources: [src("S2")], claims: [claim("c", "x", "S1", "S2")] });
  assert.equal(nextSourceId(m), "S3");
  assert.equal(nextSourceId({ ...m, sources: [], claims: [claim("c", "x", "S4")] }), "S5", "S4 is gone but still cited by a claim");
  assert.equal(nextSourceId({ ...m, brief: "As shown [S9]." }), "S10");
  assert.equal(nextSourceId(blankMission("n", 1)), "S1");
});

test("a source named twice by the model is one source; contradictions are still marked", () => {
  let n = 0;
  const made = claimsFrom([{ text: "Same", sources: ["S1", "S1"] }, { text: "Two", sources: ["S1", "S2", "S9"] }, { text: "None", sources: "S1" }, { text: " " }, null], ["S1", "S2"], () => `c${++n}`);
  assert.deepEqual(made.map((c) => [c.text, c.sourceIds, c.confidence]), [["Same", ["S1"], "single-source"], ["Two", ["S1", "S2"], "corroborated"], ["None", [], "uncorroborated"]]);
  const clash = claimsFrom([{ text: "Company revenue increased during winter quarter", sources: ["S1"] }, { text: "Company revenue never increased during winter quarter", sources: ["S2"] }], ["S1", "S2"], () => `c${++n}`);
  assert.deepEqual(clash.map((c) => c.confidence), ["contested", "contested"]);
});

test("damaged storage is read field by field; two sources saved under one id are told apart", () => {
  const raw = [null, 5, { id: "" }, { id: "a", question: 7, sources: [src("S1"), src("S1", { url: "https://second.test/" }), { id: "S2" }, "x", src("S3", { trust: "total", bytes: -4 })], claims: [claim("c", "t", "S1", "S1"), claim("c", "dup"), {}], brief: null }, { id: "a", question: "twice" }];
  const all = readMissions(raw);
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].sources.map((s) => [s.id, s.url, s.trust]), [["S1", "https://s1.test/", "unknown"], ["S4", "https://second.test/", "unknown"], ["S3", "https://s3.test/", "unknown"]]);
  assert.deepEqual([all[0].question, all[0].brief, all[0].claims.map((c) => c.sourceIds)], ["", "", [["S1"]]]);
  assert.deepEqual(readMissions(JSON.parse(JSON.stringify(all))), all, "reading what was read changes nothing");
  for (const v of [undefined, null, "x", {}]) assert.deepEqual(readMissions(v), []);
  assert.equal(readMissions(Array.from({ length: 99 }, (_, i) => ({ id: `m${i}` }))).length, MAX_MISSIONS);
});

test("stored text is capped per source and in all, oldest missions first, and no mission is dropped", () => {
  const long = "x".repeat(STORED_SOURCE_CHARS + 500), short = mission("s", { updatedAt: 1, sources: [src("S1")] });
  const big = (id, updatedAt) => mission(id, { updatedAt, sources: Array.from({ length: 50 }, (_, i) => src(`S${i + 1}`, { text: long, bytes: long.length })) });
  const kept = storedMissions([big("old", 5), big("new", 9), short]);
  assert.deepEqual(kept.map((m) => [m.id, m.sources[0].text.length]), [["old", TRIMMED_SOURCE_CHARS], ["new", STORED_SOURCE_CHARS], ["s", 5]]);
  assert.equal(kept[2], short);
  assert.equal(kept[0].sources[0].bytes, long.length, "the real length is still known");
  assert.ok(kept.flatMap((m) => m.sources).reduce((n, s) => n + s.text.length, 0) <= STORED_TEXT_TOTAL);
});

test("a late reply does not bring a deleted mission back; undo does, in its place", () => {
  const all = [mission("a", { question: "A" }), mission("b", { question: "B" }), mission("c")];
  const without = all.filter((m) => m.id !== "b");
  assert.deepEqual(editMission(without, "b", 9, () => ({ brief: "late" })).map((m) => m.id), ["a", "c"]);
  assert.deepEqual(insertMission(without, all[1], 1, "free").missions, all);
  const taken = insertMission(all, all[1], 1, "free");
  assert.deepEqual([taken.id, taken.missions.map((m) => m.id)], ["free", ["a", "free", "b", "c"]]);
});

test("at the limit nothing is pushed out to make room", () => {
  const full = Array.from({ length: MAX_MISSIONS }, (_, i) => mission(`m${i}`));
  assert.equal(ensureMission(full, "one-more", 5), full);
  assert.equal(insertMission(full, mission("x"), 0, "y"), null);
  assert.deepEqual(ensureMission([mission("a")], "n", 5).map((m) => m.id), ["n", "a"]);
});

test("a new window opens the mission changed last that no other window shows; titles and copies are named", () => {
  const all = [mission("a", { updatedAt: 1 }), mission("b", { updatedAt: 3 }), mission("c", { updatedAt: 2 })];
  assert.deepEqual([missionToOpen(all, []), missionToOpen(all, ["b"]), missionToOpen(all, ["a", "b", "c"])], ["b", "c", null]);
  assert.deepEqual([missionTitle({ name: " Tea ", question: "q" }), missionTitle({ name: "", question: "Why\n is it?" }), missionTitle({ name: "", question: " " })], ["Tea", "Why is it?", "Untitled mission"]);
  const c = copyOf(mission("a", { question: "Why?", sources: [src("S1")] }), "z", 8);
  assert.deepEqual([c.id, c.name, c.question, c.sources.length, c.createdAt], ["z", "Copy of Why?", "Why?", 1, 8]);
});

test("the note numbers its sources in the order they are cited, and never points at a wrong one", () => {
  const m = mission("a", {
    name: "Tea", question: "Is tea good?", brief: "Yes [S3]. Mostly (S1, S3) and [S1][S7].",
    sources: [src("S1"), src("S2", { title: "Un[used]", error: "404" }), src("S3", { url: "https://s3.test/a_(b)", title: "Three" })], claims: [claim("c1", "It is\nwarm", "S1"), claim("c2", "Bare")],
  });
  const note = missionNote(m, 86_400_000 * 2);
  assert.match(note, /^# Tea\n\nQuestion: Is tea good\?\n\nYes \[1\]\. Mostly \[2\]\[1\] and \[2\]\[source removed\]\.\n/);
  assert.match(note, /- It is warm \[2\] _single-source_\n- Bare \(no source\)/);
  assert.match(note, /## Sources\n\n1\. \[Three\]\(https:\/\/s3\.test\/a_%28b%29\) \(s3\.test, read 1970-01-02\)\n2\. \[Title S1\]/);
  assert.match(note, /## Read but not cited\n\n- \[Un\\\[used\\\]\]\(https:\/\/s2\.test\/\) .*_\(could not be read\)_/);
  assert.ok(!missionNote({ ...m, sources: [src("S1", { url: "javascript:alert(1)" })] }, 1).includes("javascript"));
});
