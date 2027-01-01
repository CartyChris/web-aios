/* The real ask() with stand-in stores: what it charges, and the trace it leaves. */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const root = new URL("../", import.meta.url).href;
globalThis.__ask = {};
/** The page, as far as src/lib/leaving.ts looks at it. */
const page = globalThis.window = new EventTarget();
const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const stubs = {
  react: stub("export const useState=()=>[],useRef=()=>({}),useCallback=(f)=>f"),
  "@/kernel/settings": stub("export const useSettings={getState:()=>globalThis.__ask.settings()}"),
  "@/kernel/modelcatalog": stub(`import{priceFor}from${JSON.stringify(`${root}.test-build/ai-cost.js`)};export const modelPrice=(p,m)=>priceFor(p,m,globalThis.__ask.lists[p]?.models.find((x)=>x.id===m))`),
  "@/kernel/bus": stub("export const bus={emit:(n,p)=>globalThis.__ask.spans.push({...p})}"),
  "@/kernel/bridge": stub("export const localModelFetch=()=>undefined"),
  "@/kernel/gguf-engine": stub("export async function* promptGguf(){yield 'ok'}"),
  "@/lib/petmind": stub("export const assistantSteeringLine=()=>''"),
  "./ondevice": stub("export async function* promptOnDevice(){yield 'ok'}"),
  zustand: stub("export const create=()=>(f)=>{let s=f(()=>{},()=>s);const u=()=>s;u.getState=()=>s;u.setState=(p)=>{s={...s,...(typeof p==='function'?p(s):p)}};globalThis.__ask.unpriced=u;return u}"),
  "zustand/middleware": stub("export const persist=(f)=>f,createJSONStorage=()=>null"),
  "@/kernel/memory-note": stub("export const noteFor=(q)=>`KNOWN for ${q}`"),
  "./follow-tabs": stub("export const followTabs=()=>{}"),
};
register(stub(`
const stubs=${JSON.stringify(stubs)}, root=${JSON.stringify(root)};
export async function resolve(spec, ctx, next) {
  if (ctx.parentURL?.includes("/src/")) {
    if (spec === "./settings") return next(stubs["@/kernel/settings"], ctx);
    if (stubs[spec]) return next(stubs[spec], ctx);
    if (spec === "@/kernel/ai-spend") return { url: root + "src/kernel/ai-spend.ts", format: "module-typescript", shortCircuit: true };
    const lib = spec.startsWith("@/lib/") ? spec.slice(6) : ctx.parentURL.includes("/src/lib/") && spec.startsWith("./") ? spec.slice(2) : null;
    if (lib) return next(root + ".test-build/" + lib + ".js", ctx);
  }
  const found = await next(spec, ctx);
  return found.url.endsWith(".ts") ? { ...found, format: "module-typescript" } : found;
}`));

// Node 20 cannot load a .ts file; CI runs Node 22.
const skip = !process.features.typescript;
const ask = skip ? null : (await import("../src/lib/useAI.ts")).ask;

let st, spans;
beforeEach(() => {
  spans = globalThis.__ask.spans = [];
  globalThis.__ask.lists = {};
  globalThis.__ask.unpriced?.setState({ usd: 0 });
  st = { voice: "", aboutMe: "", ai: { provider: "openai", model: "gpt-6-sol", keys: {}, baseUrls: {}, temperature: 0.7, maxTokens: 100, systemPrompt: "", budgetUsd: 10, spentUsd: 0, webAccess: false } };
  globalThis.__ask.settings = () => ({ ...st, setAI: (k, v) => { st = { ...st, ai: { ...st.ai, [k]: v } }; } });
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (e) => `data: ${JSON.stringify(e)}\n\n`;
const relay = (ms, ...ev) => async () => { await wait(ms); return new Response(ev.map(frame).join("")); };
const done = [{ delta: "a fine answer" }, { usage: { inputTokens: 100_000, outputTokens: 10_000 } }, { done: true }]; // $0.30 at gpt-6-sol
const q = { messages: [{ role: "user", content: "q" }] };
/** Streams `first`, then waits for the stop button. */
const hanging = (signal, ...first) => async () => new Response(new ReadableStream({
  start(c) {
    c.enqueue(new TextEncoder().encode(first.map(frame).join("")));
    signal.addEventListener("abort", () => c.error(new DOMException("stopped", "AbortError")));
  },
}));

test("calls one after the other, and eight side by side, all count", { skip }, async () => {
  globalThis.fetch = relay(5, ...done);
  await ask(q); await ask(q);
  assert.equal(st.ai.spentUsd, 0.6);
  await Promise.all(Array.from({ length: 8 }, () => ask(q)));
  assert.equal(st.ai.spentUsd, 3);
});

test("a stopped answer is charged as an estimate and closes its span", { skip }, async () => {
  const ac = new AbortController(), charges = [];
  globalThis.fetch = hanging(ac.signal, { delta: "word ".repeat(4000) });
  await assert.rejects(ask({ ...q, signal: ac.signal, onCharge: (c) => charges.push(c), onDelta: () => setTimeout(() => ac.abort(), 1) }), { name: "AbortError" });
  assert.equal(st.ai.spentUsd, 0.050002); // 5000 tokens out, 1 in
  assert.equal(charges.length, 1);
  assert.equal(charges[0].estimated, true);
  assert.equal(spans.length, 2);
  assert.ok(spans[1].endedAt && /Stopped/.test(spans[1].error));
});

test("a call stopped before it was sent costs nothing", { skip }, async () => {
  globalThis.fetch = async (_u, i) => { i.signal.throwIfAborted(); };
  await assert.rejects(ask({ ...q, signal: AbortSignal.abort() }));
  assert.equal(st.ai.spentUsd, 0);
});

test("a call that fails part way is charged and its span carries the error; a refused one is free", { skip }, async () => {
  globalThis.fetch = relay(1, { delta: "half ".repeat(400) }, { error: "overloaded" });
  await assert.rejects(ask(q), /overloaded/);
  assert.ok(st.ai.spentUsd > 0);
  assert.equal(spans.at(-1).error, "overloaded");
  const before = st.ai.spentUsd;
  globalThis.fetch = relay(1, { error: "401 bad key" });
  await assert.rejects(ask(q), /bad key/);
  assert.equal(st.ai.spentUsd, before);
  assert.ok(spans.at(-1).endedAt);
});

test("input tokens sent first and output tokens sent last are both charged", { skip }, async () => {
  globalThis.fetch = relay(1, { usage: { inputTokens: 100_000, outputTokens: 1 } }, { delta: "hi" }, { usage: { inputTokens: 0, outputTokens: 10_000 } }, { done: true });
  await ask(q);
  assert.equal(st.ai.spentUsd, 0.3);
});

test("a model on this computer costs nothing and runs on a spent budget", { skip }, async () => {
  st.ai.spentUsd = 10;
  await ask({ ...q, provider: "gguf", model: "my-model.gguf" });
  globalThis.fetch = async () => new Response(frame({ choices: [{ delta: { content: "hi" } }], usage: { prompt_tokens: 100_000, completion_tokens: 1000 } }));
  await ask({ ...q, provider: "ollama", model: "llama3.2" });
  assert.equal(st.ai.spentUsd, 10);
  await assert.rejects(ask(q), /budget/i);
});

test("the span keeps the real start time", { skip }, async () => {
  globalThis.fetch = relay(60, ...done);
  await ask(q);
  const s = spans.reduce((a, b) => ({ ...a, ...b }), {});
  assert.ok(s.endedAt - s.startedAt >= 50, `${s.endedAt - s.startedAt} ms`);
});

test("the picker's live price is what is charged, and an unknown price is said to be", { skip }, async () => {
  globalThis.fetch = relay(1, ...done);
  globalThis.__ask.lists = { openai: { models: [{ id: "gpt-6-sol", inUsd: 1, outUsd: 20 }] } };
  await ask(q);
  assert.equal(st.ai.spentUsd, 0.3); // $0.10 in + $0.20 out
  assert.equal(globalThis.__ask.unpriced.getState().usd, 0);
  const r = await ask({ ...q, model: "brand-new" });
  assert.equal(r.priceKnown, false);
  assert.equal(globalThis.__ask.unpriced.getState().usd, 0.45); // 0.1M x $3 + 0.01M x $15
});

test("a message that costs more to send than what is left is refused before it is sent", { skip }, async () => {
  let sent = 0;
  globalThis.fetch = async (...a) => { sent++; return relay(1, ...done)(...a); };
  st.ai.spentUsd = 9.99;
  const long = { messages: [{ role: "user", content: "word ".repeat(40_000) }] }; // 50,000 tokens in
  await assert.rejects(ask(long), /budget of \$10\.00.*\$0\.0100 is left/);
  assert.equal(sent, 0);
  assert.equal(st.ai.spentUsd, 9.99);
  await ask(q);
  assert.equal(sent, 1, "a short one still fits");
});

test("a long message to a model on this computer is never refused", { skip }, async () => {
  st.ai.spentUsd = 9.9999;
  assert.equal((await ask({ provider: "gguf", model: "mine", messages: [{ role: "user", content: "word ".repeat(40_000) }] })).text, "ok");
});

/* A page that leaves: the browser breaks the request off while the page still runs. */
const brokenStream = async () => {
  let sent = false;
  return new Response(new ReadableStream({ pull(c) { if (sent) c.error(new TypeError("network error")); else { sent = true; c.enqueue(new TextEncoder().encode(frame({ delta: "half ".repeat(400) }))); } } }));
};
const bridge = { provider: "bridge", model: "claude" };
for (const [what, fetchIt, opts] of [
  ["a request that never got an answer", async () => { throw new TypeError("Failed to fetch"); }, {}],
  ["an answer cut off in the middle", brokenStream, {}],
  ["a local model's answer cut off in the middle", async () => new Response(new ReadableStream({ start(c) { c.error(new TypeError("network error")); } })), { provider: "ollama", model: "llama3.2" }],
  ["a Bridge that was not reached", async () => { throw new TypeError("Failed to fetch"); }, bridge],
  ["a Bridge answer cut off in the middle", async () => ({ ok: true, status: 200, json: async () => { throw new TypeError("network error"); } }), bridge],
]) test(`${what} is a failure at once, and is held while the page leaves`, { skip }, async (t) => {
  st.ai.keys = { bridge: "token" };
  globalThis.fetch = fetchIt;
  await assert.rejects(ask({ ...q, ...opts }));
  assert.ok(spans.at(-1).endedAt, "the page stays: recorded at once");

  spans.length = 0;
  st.ai.spentUsd = 0;
  const real = setTimeout, soon = () => new Promise((r) => real(r, 20));
  let now = performance.now(), failed = false;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  page.dispatchEvent(new Event("beforeunload"));
  const call = ask({ ...q, ...opts }).catch(() => { failed = true; });
  const pass = async (ms) => { now += ms; t.mock.timers.tick(ms); await soon(); };
  await soon();
  await pass(2400);
  assert.equal(failed, false);
  assert.equal(spans.length, 1, "the span is still open");
  assert.equal(st.ai.spentUsd, 0);
  await pass(200);
  await call;
  assert.equal(failed, true, "the page stayed after all, so the failure is told");
  assert.ok(spans.at(-1).endedAt);
  now = -60_000;
  page.dispatchEvent(new Event("pagehide")); // long ago, for the next test
});

test("an error that was answered, and a stop, are never held", { skip }, async () => {
  page.dispatchEvent(new Event("pagehide"));
  const began = Date.now();
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "bad key" }), { status: 401 });
  await assert.rejects(ask(q), /bad key/);
  const ac = new AbortController();
  globalThis.fetch = hanging(ac.signal, { delta: "word" });
  await assert.rejects(ask({ ...q, signal: ac.signal, onDelta: () => ac.abort() }), { name: "AbortError" });
  assert.ok(Date.now() - began < 1000);
});

/* ── When a model does not answer ─────────────────────────────────────────── */

/** Each call to fetch gets the next of these; the models asked are kept. */
const inTurn = (...replies) => { const models = []; globalThis.fetch = async (_u, i) => { models.push(JSON.parse(i.body).model); return relay(1, ...(replies[models.length - 1] ?? replies.at(-1)))(); }; return models; };
const no = (error) => [{ error }];

test("a busy provider is asked again, and the answer is the same as any other", { skip }, async () => {
  const models = inTurn(no("529 overloaded_error"), done);
  const r = await ask(q);
  assert.equal(r.text, "a fine answer");
  assert.equal(r.answeredBy, undefined);
  assert.deepEqual(models, ["gpt-6-sol", "gpt-6-sol"]);
  assert.equal(st.ai.spentUsd, 0.3, "the refused try was free");
});

test("a backup answers when the model cannot, says so once, and only if one was chosen", { skip }, async () => {
  st.ai.backups = [{ provider: "anthropic", model: "claude-x" }, { provider: "openai", model: "gpt-6-sol" }];
  const models = inTurn(no("402 insufficient_quota"), done);
  const r = await ask(q); await ask(q);
  assert.deepEqual(r.answeredBy, { provider: "anthropic", model: "claude-x" });
  assert.deepEqual(models, ["gpt-6-sol", "claude-x", "gpt-6-sol"]);
  const news = spans.filter((x) => /answered instead/.test(x.title ?? ""));
  assert.equal(news.length, 1);
  assert.match(news[0].body, /out of credit/);
  st.ai.backups = [];
  inTurn(no("402 insufficient_quota"));
  await assert.rejects(ask(q), /insufficient_quota/);
});

test("no other model is asked for one that was named, a wrong request, a spent budget, or an answer that began", { skip }, async () => {
  st.ai.backups = [{ provider: "anthropic", model: "claude-x" }];
  let models = inTurn(no("401 bad key"), done);
  await assert.rejects(ask({ ...q, model: "gpt-5.2" }), /bad key/);
  assert.deepEqual(models, ["gpt-5.2"]);
  models = inTurn(no("400 messages: at least one message is required"), done);
  await assert.rejects(ask(q), /at least one/);
  assert.equal(models.length, 1);
  models = inTurn([{ delta: "It was " }, { error: "overloaded" }], done);
  await assert.rejects(ask(q), /overloaded/);
  assert.equal(models.length, 1);
  st.ai.spentUsd = 10;
  models = inTurn(done);
  await assert.rejects(ask(q), /AI budget/);
  assert.equal(models.length, 0);
});

test("when nobody answers, the error is the chosen model's, and Stop ends the waiting", { skip }, async () => {
  st.ai.backups = [{ provider: "anthropic", model: "claude-x" }];
  inTurn(no("model_not_found: gpt-6-sol"), no("401 no such key"));
  await assert.rejects(ask(q), /gpt-6-sol/);
  const ac = new AbortController(), models = inTurn(no("503 unavailable"));
  setTimeout(() => ac.abort(), 60);
  const t = performance.now();
  await assert.rejects(ask({ ...q, signal: ac.signal }), { name: "AbortError" });
  assert.ok(performance.now() - t < 500);
  assert.equal(models.length, 1);
});

test("memories go along only when they were allowed, and never where the prompt is sent as given", { skip }, async () => {
  const systems = [];
  globalThis.fetch = async (_u, i) => { systems.push(JSON.parse(i.body).messages.find((m) => m.role === "system")?.content ?? ""); return relay(1, ...done)(); };
  await ask({ ...q, system: "S" });
  st.ai.useMemories = true;
  await ask({ ...q, system: "S" });
  await ask({ ...q, system: "S", persona: false });
  assert.deepEqual(systems, ["S", "S\n\nKNOWN for q", "S"]);
});
