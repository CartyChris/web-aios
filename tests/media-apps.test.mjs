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
