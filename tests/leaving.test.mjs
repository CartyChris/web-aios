/* A request that breaks off because the page is leaving must not be reported before the page is gone. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { watchLeaving, holdIfLeaving, brokeOff, LEAVING_MS } from "../.test-build/leaving.js";

function setUp() {
  const page = new EventTarget(), sleeps = [];
  let now = 10_000;
  const hold = watchLeaving(page, { now: () => now, sleep: (ms) => new Promise((done) => sleeps.push({ at: now + ms, done })) });
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    page, hold,
    async pass(ms) {
      now += ms;
      for (const s of sleeps.splice(0)) if (s.at <= now) s.done(); else sleeps.push(s);
      await settle();
    },
    async start() { const h = { over: false }; void hold().then(() => { h.over = true; }); await settle(); return h; },
  };
}

test("nothing is held while the page stays", async () => {
  assert.equal((await setUp().start()).over, true);
  await holdIfLeaving(); // no window here: it must still be callable
});

for (const type of ["beforeunload", "pagehide"]) test(`a failure straight after ${type} is held until ${LEAVING_MS} ms after it`, async () => {
  const s = setUp();
  s.page.dispatchEvent(new Event(type));
  await s.pass(400);
  const h = await s.start();
  assert.equal(h.over, false);
  await s.pass(LEAVING_MS - 401);
  assert.equal(h.over, false);
  await s.pass(1);
  assert.equal(h.over, true);
  assert.equal((await s.start()).over, true, "a later failure is not held");
});

test("a pagehide during the wait makes it longer", async () => {
  const s = setUp();
  s.page.dispatchEvent(new Event("beforeunload"));
  const h = await s.start();
  await s.pass(2000);
  s.page.dispatchEvent(new Event("pagehide"));
  await s.pass(500);
  assert.equal(h.over, false);
  await s.pass(2000);
  assert.equal(h.over, true);
});

test("the listeners never bring up the browser's question", () => {
  const { page } = setUp();
  const e = new Event("beforeunload", { cancelable: true });
  page.dispatchEvent(e);
  assert.equal(e.defaultPrevented, false);
});

test("a broken connection is told from an error that was answered", () => {
  assert.equal(brokeOff(new TypeError("Failed to fetch")), true);
  assert.equal(brokeOff(new DOMException("gone", "AbortError")), true);
  assert.equal(brokeOff(new Error("Could not reach the Bridge", { cause: new TypeError("Failed to fetch") })), true);
  assert.equal(brokeOff(new Error("401 bad key")), false);
  assert.equal(brokeOff(undefined), false);
});
