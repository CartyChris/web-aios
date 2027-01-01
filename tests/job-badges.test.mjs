/* What an app's icon says about its work. */
import test from "node:test";
import assert from "node:assert/strict";
import { badges } from "../.test-build/job-badges.js";

test("waiting work is counted, going work is a ring, and the rest says nothing", () => {
  const j = (appId, status, kind = "agent") => ({ status, kind, ...(appId ? { target: { appId } } : {}) });
  const b = badges([j("loop", "running"), j("loop", "blocked"), j("loop", "blocked"), j("swarm", "running"), j("chat", "done"), j("ide", "error"), j("browser", "running", "load"), j(null, "blocked")]);
  assert.deepEqual([...b], [["loop", { needs: 2, busy: true }], ["swarm", { needs: 0, busy: true }]]);
});
