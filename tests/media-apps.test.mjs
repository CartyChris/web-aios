/* Video jobs, Media Deck, Asset Studio and Forge 3D: work that used to be lost or refused. */
import test from "node:test";
import assert from "node:assert/strict";
import * as M from "../.test-build/media.js";
import * as J from "../.test-build/media-jobs.js";

async function poll(t, answers, opts) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const real = globalThis.fetch; let polls = 0, out;
  globalThis.fetch = async () => { const a = answers[Math.min(polls++, answers.length - 1)]; if (a instanceof Error) throw a; return new Response(JSON.stringify(a.body), { status: a.status ?? 200 }); };
  try {
    const run = M.awaitMedia("veo-3", { status: "pending", handle: "operations/1" }, opts).then((r) => { out = r; }, (e) => { out = { threw: e.message }; });
    for (let i = 0; i < 80 && !out; i++) { t.mock.timers.tick(15_000); await new Promise((r) => setImmediate(r)); }
    await run;
    return { ...out, polls };
  } finally { globalThis.fetch = real; }
}
const DONE = { body: { status: "done", dataUrl: "data:video/mp4;base64,AA" } }, PENDING = { body: { status: "pending", handle: "operations/1" } };

test("video: a dropped connection and a busy relay do not abandon a paid job", async (t) => {
  const r = await poll(t, [new TypeError("Failed to fetch"), { status: 502, body: { error: "Bad gateway" } }, PENDING, { status: 429, body: { error: "Slow down" } }, DONE]);
  assert.equal(r.status, "done"); assert.equal(r.polls, 5);
});
test("video: the provider saying it failed ends the wait at once", async (t) => {
  const r = await poll(t, [{ body: { status: "error", error: "Blocked by the safety filter" } }]);
  assert.deepEqual([r.status, r.error, r.unasked, r.polls], ["error", "Blocked by the safety filter", undefined, 1]);
});
test("video: giving up hands back the handle", async (t) => {
  const lost = await poll(t, [new TypeError("Failed to fetch")]);
  assert.deepEqual([lost.status, lost.unasked, lost.handle], ["error", true, "operations/1"]);
});
test("video: running out of time hands back the handle", async (t) => {
  const slow = await poll(t, [PENDING]);
  assert.deepEqual([slow.status, slow.unasked, slow.handle], ["error", true, "operations/1"]);
});

const job = (id, over = {}) => ({ id, modelId: "veo-3", model: "Veo 3", provider: "google", prompt: "a fox", startedAt: 1000, ...over });
test("video jobs: saved ones are checked, and nothing but the known fields is kept", () => {
  assert.deepEqual(J.readJobs(null), []);
  assert.deepEqual(J.readJobs([job("a", { apiKey: "secret" }), job("a"), { id: 5 }, null, { id: "b" }, job("c", { startedAt: "x", prompt: {} })]), [job("a"), job("c", { startedAt: 0, prompt: "" })]);
});
test("video jobs: over the limit, a finished one goes before one still being made", () => {
  let list = [];
  for (let i = 0; i < J.MAX_JOBS; i++) list = J.keepJob(list, job(`j${i}`, { startedAt: i + 1 }));
  list = J.jobDone(list, "j7", 99);
  list = J.keepJob(list, job("new"));
  assert.equal(list.length, J.MAX_JOBS);
  assert.ok(!list.some((j) => j.id === "j7") && list.some((j) => j.id === "j0"));
  assert.equal(J.forgetJob(list, "new").length, J.MAX_JOBS - 1);
});
test("video jobs: the line says how long ago", () => {
  assert.equal(J.jobLine(job("a", { startedAt: 0 }), 4 * 60_000 + 5000), "A video you started 4 minutes ago is still being made.");
  assert.equal(J.jobLine(job("a", { startedAt: 0 }), 5000), "A video you started just now is still being made.");
  assert.match(J.jobLine(job("a", { doneAt: 1 }), 3_600_001), /made 1 hour ago/);
});

import * as G from "../.test-build/forge-doc.js";
import { initHistory, record, undo } from "../.test-build/undo-history.js";
const BLANK = { name: "Untitled scene", entities: [], lights: [{ id: "key", name: "Key", kind: "directional", position: [0, 5, 0], color: "#ffffff", intensity: 1, range: 0, on: true }], fx: [], gravity: -9.81, ambient: 0.34, sky: "#93b7d8", fog: 260 };
const ent = (id, x = 0) => ({ id, name: id, assetId: null, visible: true, position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], parts: [] });

test("forge: a damaged scene opens, and reading twice changes nothing", () => {
  assert.equal(G.readScene({ entities: "no" }, BLANK), null);
  assert.equal(G.readScene(null, BLANK), null);
  const s = G.readScene({ name: 7, entities: [ent("a"), ent("a"), null, 4, { parts: [null, { shape: 3, position: ["x"] }] }], lights: "none", fx: [{ rate: 1e6 }], sky: {} }, BLANK);
  assert.equal(s.entities.length, 3);
  assert.equal(new Set(s.entities.map((e) => e.id)).size, 3);
  assert.deepEqual(s.entities[2].parts[0].position, [0, 0, 0]);
  assert.equal(s.name, "Untitled scene"); assert.equal(s.sky, "#93b7d8"); assert.equal(s.lights, BLANK.lights); assert.equal(s.fx[0].rate, 200);
  assert.deepEqual(G.readScene({ entities: [], lights: [] }, BLANK).lights, [], "lights someone deleted stay deleted");
  assert.equal(JSON.stringify(G.readScene(JSON.parse(JSON.stringify(s)), BLANK)), JSON.stringify(s));
});
test("forge: undo here keeps what another tab built", () => {
  const start = { ...BLANK, entities: [ent("house")] };
  let h = record(initHistory(start), { ...start, entities: [ent("house", 5)] }, { now: 1 });
  h = G.takeIn(h, { ...h.present, entities: [...h.present.entities, ent("tree")] });
  assert.deepEqual(h.present.entities.map((e) => e.id), ["house", "tree"]);
  const back = undo(h).present;
  assert.deepEqual(back.entities.map((e) => [e.id, e.position[0]]), [["house", 0], ["tree", 0]]);
});

import * as O from "../.test-build/forge-ops.js";
import { SHAPES } from "../.test-build/forge-schema.js";
import * as A from "../.test-build/asset-io.js";
test("asset studio: every shape the brief offers is kept, and so is glass", () => {
  const r = O.sanitizeParts(SHAPES.map((shape) => ({ shape, opacity: 0.25 })));
  assert.deepEqual([r.parts.map((p) => p.shape), r.reshaped, r.parts[0].opacity], [[...SHAPES], 0, 0.25]);
});
test("asset studio: an import with the wrong types can still be opened", () => {
  const [a, b, ...rest] = A.readAssets([{ name: 5, tags: "wood", parts: [null, { shape: "wedge", position: "x", scale: [0, 1, 1], color: {} }, { id: "p1" }, { id: "p1" }] }, { id: "asset", parts: [] }, { name: "no parts" }, { parts: {} }, null], ["asset"]);
  assert.equal(rest.length, 0);
  assert.deepEqual([a.id, b.id], ["asset_2", "asset_3"]);
  assert.deepEqual([a.name, a.tags, a.physics.bodyType, a.kind], ["Asset", [], "dynamic", "prop"]);
  assert.deepEqual(a.parts[0], { id: "p1", name: "Part 1", shape: "wedge", position: [0, 0, 0], scale: [0, 1, 1] });
  assert.equal(new Set(a.parts.map((p) => p.id)).size, 3);
  assert.deepEqual(A.readAssets([JSON.parse(JSON.stringify(a))]), [a], "reading what was read changes nothing");
});

import * as D from "../.test-build/media-deck.js";
test("media deck: attaching more files keeps the earlier ones playable", () => {
  const one = D.mergeUrls({}, { a: "blob:1" }, null), two = D.mergeUrls(one.urls, { b: "blob:2" }, "a");
  assert.deepEqual(two, { urls: { a: "blob:1", b: "blob:2" }, revoke: [] });
  assert.deepEqual(D.mergeUrls(two.urls, { a: "blob:3", b: "blob:4" }, "a"), { urls: { a: "blob:1", b: "blob:4" }, revoke: ["blob:3", "blob:2"] });
});
test("media deck: a file can be in two decks, and come back after it was removed", () => {
  const f = { name: "My song.mp3", type: "audio/mpeg", size: 9 }, id = D.trackId(f.name, f.size);
  assert.equal(id, "tr_My_song_mp3_9", "the ids saved before still match");
  assert.deepEqual(D.newTracks([f, f], []).map((t) => t.id), [id]);
  assert.deepEqual(D.newTracks([f], [id]), []);
});
