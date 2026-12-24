/** The POST routes that spend a key answer only JSON from this site, and poll only a job name. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { canLoadRoutes, loadRoute } from "./route-harness.mjs";

const skip = !canLoadRoutes;
const OWN = { host: "os.test", origin: "http://os.test", "content-type": "application/json" };

/** Run with fake deployment keys and a fetch that records instead of leaving the machine. */
async function watched(run) {
  const calls = [];
  const realFetch = globalThis.fetch;
  const keys = ["OPENAI_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY", "STEEL_API_KEY", "TYPESAFE_API_KEY"];
  const had = keys.map((k) => process.env[k]);
  keys.forEach((k) => { process.env[k] = `fake-${k}`; });
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return Response.json({ id: "s1", name: "models/veo-3.0-generate-001/operations/abc", data: [{ b64_json: "AA==" }], choices: [{ message: { content: "hi" } }] });
  };
  try { await run(calls); } finally {
    globalThis.fetch = realFetch;
    keys.forEach((k, i) => { if (had[i] === undefined) delete process.env[k]; else process.env[k] = had[i]; });
  }
}

const post = async (route, headers, body) => {
  const { POST } = await loadRoute(route);
  const { NextRequest } = await import("next/server.js");
  return POST(new NextRequest(`http://os.test/api/${route}`, { method: "POST", headers, body: JSON.stringify(body) }));
};

const ROUTES = [
  ["ai/chat", { provider: "openai", model: "m", messages: [{ role: "user", content: "hi" }] }],
  ["ai/media", { modelId: "veo-3", prompt: "a film" }],
  ["ai/systemone", { state: 1, questions: {} }],
  ["cloudbrowser", { action: "release", sessionId: "abcdefgh" }],
];

test("a form post or another site's request spends nothing", { skip }, () => watched(async (calls) => {
  for (const [route, body] of ROUTES) {
    assert.equal((await post(route, { host: "os.test", origin: "https://evil.test", "content-type": "text/plain" }, body)).status, 403, route);
    assert.equal((await post(route, { ...OWN, "content-type": "text/plain" }, body)).status, 415, route);
  }
  assert.equal(calls.length, 0);
}));

test("the OS's own JSON still works on the deployment key, model override included", { skip }, () => watched(async (calls) => {
  const res = await post("ai/media", OWN, { modelId: "veo-3", prompt: "a film", model: "veo-other" });
  assert.equal(res.status, 200);
  assert.match(calls.at(-1).url, /models\/veo-other:predictLongRunning/);
  assert.equal((await post("cloudbrowser", OWN, { action: "release", sessionId: "abcdefgh" })).status, 200);
}));

test("a video poll fetches only a job name", { skip }, () => watched(async (calls) => {
  for (const handle of ["files", "models", "../v1/files", "models/x:predict", "operations/a?alt=media", "operations/a/../../files"]) {
    assert.equal((await post("ai/media", OWN, { op: "poll", modelId: "veo-3", handle })).status, 400, handle);
  }
  assert.equal(calls.length, 0);
  for (const handle of ["operations/abc-1_2", "models/veo-3.0-generate-001/operations/abc"]) {
    assert.equal((await post("ai/media", OWN, { op: "poll", modelId: "veo-3", handle })).status, 200, handle);
  }
  assert.equal(calls.length, 2);
}));

test("every provider call the media route makes carries a deadline", { skip }, () => watched(async (calls) => {
  const bodies = [
    { modelId: "or-gpt-image", prompt: "p" }, { modelId: "gemini-image", prompt: "p" }, { modelId: "veo-3", prompt: "p" },
    { op: "poll", modelId: "veo-3", handle: "operations/abc" },
  ];
  for (const body of bodies) await post("ai/media", OWN, body);
  assert.equal(calls.length, bodies.length);
  for (const c of calls) assert.ok(c.init.signal instanceof AbortSignal, c.url.split("?")[0]);
}));
