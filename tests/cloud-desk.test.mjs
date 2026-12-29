/* A cloud session costs credits every minute. Whatever is pressed while one is starting, there is
 * at most one per window, and every one that was started is released. */
import test from "node:test";
import assert from "node:assert/strict";
import { createCloudDesk } from "../.test-build/cloud-desk.js";

function rig() {
  const log = [], arrivals = [], shown = [];
  const desk = createCloudDesk((s) => log.push(`release ${s}`), (s) => shown.push(s));
  const calls = {
    create: (url) => { log.push(`create ${url}`); return new Promise((ok, fail) => arrivals.push({ ok, fail })); },
    navigate: async (s, url) => { log.push(`${s} -> ${url}`); },
  };
  return { log, shown, desk, go: (url) => desk.go(url, calls), arrive: (i, s) => arrivals[i].ok(s), fail: (i) => arrivals[i].fail(new Error("no")) };
}
const settle = () => new Promise((r) => setImmediate(r));

test("Enter pressed twice starts one session, and it ends up on the last address", async () => {
  const r = rig(), both = [r.go("a"), r.go("a"), r.go("b")];
  r.arrive(0, "s1"); await Promise.all(both);
  assert.deepEqual(r.log, ["create a", "s1 -> b"]);
  await r.go("c");
  assert.deepEqual(r.log.slice(2), ["s1 -> c"]);
});

test("a window closed while its session starts releases it on arrival, and starts nothing after", async () => {
  const r = rig(), p = r.go("a");
  r.desk.close(); r.arrive(0, "s1"); await p; await r.go("b");
  assert.deepEqual([r.log, r.shown], [["create a", "release s1"], []]);
  r.desk.open(); void r.go("c"); await settle();
  assert.equal(r.log.at(-1), "create c");
});

test("closing releases a running session once; Stop hands it back instead", async () => {
  const a = rig(), p = a.go("a"); a.arrive(0, "s1"); await p;
  a.desk.close(); a.desk.close();
  assert.deepEqual([a.log, a.shown], [["create a", "release s1"], ["s1", null]]);
  const b = rig(), q = b.go("a"); b.arrive(0, "s1"); await q;
  assert.deepEqual([b.desk.stop(), b.desk.stop(), b.log], ["s1", null, ["create a"]]);
});

test("stopped while starting and started again: the late one is released, the new one is kept", async () => {
  const r = rig(), p = r.go("a"); r.desk.stop();
  const q = r.go("b"); r.arrive(0, "old"); r.arrive(1, "new"); await p; await q; await r.go("c");
  assert.deepEqual(r.log, ["create a", "create b", "release old", "new -> c"]);
});

test("a start that fails says so and can be tried again", async () => {
  const r = rig(), p = r.go("a"); r.fail(0); await assert.rejects(p);
  const q = r.go("a"); r.arrive(1, "s2"); await q;
  assert.deepEqual([r.log, r.shown], [["create a", "create a"], ["s2"]]);
});
