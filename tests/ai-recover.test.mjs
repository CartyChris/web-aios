/* Which trouble a provider's words mean, and who is asked next. */
import test from "node:test";
import assert from "node:assert/strict";
import { backupsFor, troubleOf, waitFor } from "../.test-build/ai-recover.js";

test("what providers really say is read as what it means", () => {
  const all = {
    busy: ["529 Overloaded \u2014 {\"type\":\"overloaded_error\"}", "429 Too Many Requests \u2014 Rate limit reached for gpt-5 in tokens per min", "503 Service Unavailable \u2014 The model is overloaded. Please try again later.", "Failed to fetch", "Load failed", "500 Internal Server Error"],
    spent: ["429 Too Many Requests \u2014 You exceeded your current quota, please check your plan and billing details.", "400 Bad Request \u2014 Your credit balance is too low to access the Anthropic API.", "402 Payment Required"],
    key: ["401 Unauthorized \u2014 Incorrect API key provided: sk-***", "No API key for Anthropic. Add one in Settings.", "403 Forbidden"],
    gone: ["404 Not Found \u2014 The model `gpt-4-32k` does not exist or you do not have access to it.", "model_not_found"],
    other: ["400 Bad Request \u2014 messages.0: all messages must have non-empty content", "AI budget of $10.00 reached. Raise it in Settings \u2192 AI to continue.", "Google blocked this prompt and gave no answer (SAFETY).", ""],
  };
  for (const [want, said] of Object.entries(all)) for (const x of said) assert.equal(troubleOf(x), want, x);
});

test("only a busy model is tried again, twice, a little later each time", () => {
  assert.deepEqual([1, 2, 3].map((n) => waitFor("busy", n)).map((w) => w === null ? null : w > 0), [true, true, null]);
  assert.ok(waitFor("busy", 2) > waitFor("busy", 1));
  for (const t of ["spent", "key", "gone", "other"]) assert.equal(waitFor(t, 1), null);
});

test("each backup is asked once, never the model that failed, and a damaged list is no list", () => {
  const own = { provider: "a", model: "m" }, b = { provider: "b", model: "n" };
  assert.deepEqual(backupsFor([own, b, b, { provider: "c", model: " " }, null, 3], own), [b]);
  for (const bad of [undefined, null, "x", {}]) assert.deepEqual(backupsFor(bad, own), []);
});
