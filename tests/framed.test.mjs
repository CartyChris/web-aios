/* The bridge for whole framed apps. The shim is run for real, in its own JS context. */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as F from "../.test-build/framed.js";

function frame(ls = {}, ai = true, reply = () => ({ ok: true })) {
  const listeners = [], sent = [], parent = { postMessage: (m, o) => { sent.push([m, o]); queueMicrotask(() => { const r = reply(m); for (const x of [r].flat()) for (const l of listeners) l({ source: parent, data: { [F.HOST_KEY]: m[F.HOST_KEY], id: m.id, ...x }, stopImmediatePropagation() {} }); }); } };
  const html = F.injectHost("<!doctype html><html><head><title>x</title></head><body></body></html>", { token: "T", origin: "https://os", ls, ai });
  const ctx = { parent, addEventListener: (_t, l) => listeners.push(l), Blob, DOMException, queueMicrotask, console: { error() {} } };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(/<script>([\s\S]*?)<\/script>/.exec(html)[1], ctx);
  return { w: ctx, sent, html, listeners, parent };
}
test("the bridge is the first thing in the document, and saved text cannot break out of it", () => {
  const evil = { a: "</script><script>alert(1)</script> $&" }, { w, html } = frame(evil);
  assert.ok(html.indexOf("<script>") < html.indexOf("<title>"));
  assert.equal(html.match(/<\/script>/g).length, 1); assert.equal(w.localStorage.getItem("a"), evil.a);
});
test("localStorage behaves like the real one, and every change is sent home", () => {
  const { w, sent } = frame({ seen: "1" }), s = w.localStorage;
  s.setItem("n", 5); s.plain = "x"; assert.equal(s.getItem("n"), "5"); assert.equal(s.plain, "x"); assert.equal(s.getItem("nope"), null); assert.equal(s.nope, undefined);
  assert.equal(s.length, 3); assert.equal(s.key(0), "seen"); assert.deepEqual([...Object.keys(s)], ["seen", "n", "plain"]); delete s.plain; s.removeItem("seen"); assert.equal(s.length, 1);
  // Names that are also methods are still ordinary keys.
  s.setItem("getItem", "g"); assert.equal(s.getItem("getItem"), "g"); s.clear(); assert.equal(s.length, 0);
  assert.throws(() => s.setItem("big", "x".repeat(F.LS_LIMIT)), { name: "QuotaExceededError" });
  assert.deepEqual(sent.map(([m]) => m.op), ["ls.put", "ls.put", "ls.del", "ls.del", "ls.put", "ls.clear"]); assert.ok(sent.every(([, o]) => o === "https://os"));
  const n = sent.length; w.sessionStorage.setItem("a", "b"); assert.equal(sent.length, n);
});
test("files cross as bytes and arrive as files", async () => {
  const { w, sent } = frame(); await w.aiosHost.db.put("f", "1", { id: "1", name: "a.txt", blob: new Blob(["hello"], { type: "text/plain" }) });
  const rec = F.unpackRecord(sent[0][0].a.v); assert.ok(rec.blob instanceof Blob); assert.equal(await rec.blob.text(), "hello"); assert.equal(rec.blob.type, "text/plain"); assert.equal(rec.name, "a.txt");
});
test("a model only where allowed; parts stream, errors are errors", async () => {
  await assert.rejects(frame({}, false).w.aiosHost.ask({}), /may not/);
  const parts = [], r = await frame({}, true, () => [{ part: { text: "he" } }, { ok: { text: "hello" } }]).w.aiosHost.ask({ messages: [] }, { onPart: (p) => parts.push(p.text) });
  assert.equal(r.text, "hello"); assert.deepEqual(parts, ["he"]);
  await assert.rejects(frame({}, true, () => ({ err: "No key", name: "AbortError" })).w.aiosHost.ask({}), { message: "No key", name: "AbortError" });
});
test("messages without this run's token are nothing, on both sides", async () => {
  assert.equal(F.readHostCall({ [F.HOST_KEY]: "other", id: 1, op: "db.all" }, "T"), null); assert.equal(F.readHostCall({ [F.HOST_KEY]: "", id: 1, op: "x" }, ""), null); assert.equal(F.readHostCall(null, "T"), null);
  assert.deepEqual(F.readHostCall({ [F.HOST_KEY]: "T", id: 1, op: "db.all", a: 5 }, "T"), { id: 1, op: "db.all", a: {} });
  const f = frame({}, true, () => []); let done = false; void f.w.aiosHost.db.get("f", "1").then(() => { done = true; });
  for (const l of f.listeners) { l({ source: {}, data: { [F.HOST_KEY]: "T", id: 1, ok: 1 }, stopImmediatePropagation() {} }); l({ source: f.parent, data: { [F.HOST_KEY]: "X", id: 1, ok: 1 }, stopImmediatePropagation() {} }); }
  await new Promise((r) => setTimeout(r, 5)); assert.equal(done, false);
});
test("a tool conversation survives the trip", () => {
  const { system, messages } = F.readWire([{ role: "system", content: "S" }, { role: "user", content: [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }, { type: "image_url", image_url: { url: "https://evil/x.png" } }] },
    { role: "assistant", content: "", reasoning: "hm", tool_calls: [{ id: "c1", signature: "sig", function: { name: "find", arguments: "{\"q\":1}" } }] }, { role: "tool", tool_call_id: "c1", content: "r" }, { role: "root", content: "no" }, null]);
  assert.equal(system, "S");
  assert.deepEqual(messages, [{ role: "user", content: [{ type: "text", text: "see" }, { type: "image", dataUrl: "data:image/png;base64,AA" }] }, { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "find", args: "{\"q\":1}", signature: "sig" }], reasoning: "hm" }, { role: "tool", content: "r", toolCallId: "c1", toolName: "find" }]);
  assert.deepEqual(F.readTools([{ function: { name: "ok", parameters: 4 } }, { function: { name: "bad name" } }]), [{ name: "ok", description: "", parameters: { type: "object", properties: {} } }]);
});
