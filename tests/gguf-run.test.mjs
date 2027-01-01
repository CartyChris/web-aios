import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWith, chatWith, testRunWith, describeTestRun, TEST_PROMPT, TEST_TOKENS } from "../.test-build/gguf-run.js";
import { engineArgs, DEFAULT_SETTINGS, FIELDS } from "../.test-build/gguf-settings.js";
import { contextFor } from "../.test-build/gguf.js";

// A fake engine that records every call, in the shape of wllama's loadModel and createChatCompletion.
function fake({ chunks = [], loadError, chatError, streamError } = {}) {
  const calls = { load: [], chat: [] };
  return {
    calls,
    async loadModel(blobs, params) { calls.load.push([blobs, params]); if (loadError) throw new Error(loadError); },
    async createChatCompletion(params) {
      calls.chat.push(params);
      if (chatError) throw new Error(chatError);
      return (async function* () {
        for (const c of chunks) yield c;
        if (streamError) throw streamError;
      })();
    },
  };
}
const piece = (t, timings) => ({ choices: [{ delta: { content: t } }], ...(timings ? { timings } : {}) });
const clock = (step = 250) => { let t = 1000; return () => (t += step); };
const drain = async (gen) => { let out = ""; for await (const p of gen) out += p; return out; };

// The calls the engine got before settings existed, copied from the old gguf-engine.ts.
const oldLoad = (trained, isPhone) => [["BLOB"], { n_ctx: contextFor(trained, isPhone) }];
const oldChat = (messages, signal, opts, isPhone) => ({
  messages, stream: true, abortSignal: signal,
  ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
  max_tokens: Math.min(opts.maxTokens ?? 1024, isPhone ? 1024 : 4096),
});

test("with default settings the engine is called exactly as it was before settings existed", async () => {
  const messages = [{ role: "system", content: "Be brief." }, { role: "user", content: "Hi" }];
  for (const isPhone of [true, false]) for (const trained of [undefined, 1024, 4096, 131072]) for (const req of [{}, { temperature: 0.7 }, { temperature: 0, maxTokens: 300 }, { maxTokens: 20000 }]) {
    for (const signal of [undefined, new AbortController().signal]) {
      const f = fake({ chunks: [piece("ok")] });
      const a = engineArgs(DEFAULT_SETTINGS, { trainedContext: trained }, { phone: isPhone, isolated: false }, req);
      await loadWith(f, "BLOB", a.load, clock());
      assert.equal(await drain(chatWith(f, a.chat, messages, signal)), "ok");
      assert.deepEqual(f.calls.load, [oldLoad(trained, isPhone)]);
      assert.deepEqual(f.calls.chat, [oldChat(messages, signal, req, isPhone)]);
    }
  }
});

const SAMPLE = {
  contextLength: 8192, batchSize: 256, microBatchSize: 128, flashAttention: "off", cacheTypeK: "q8_0", cacheTypeV: null, threads: null, contextShift: "off",
  temperature: 0.4, topK: 25, topP: 0.8, minP: 0.1, repeatPenalty: 1.2, repeatLastN: 32, presencePenalty: 0.3, frequencyPenalty: 0.2, seed: 7, maxTokens: 222,
};
test("each setting changes one argument of the real engine call and nothing else", async () => {
  const device = { phone: false, isolated: true, cores: 8 };
  const callWith = async (settings) => {
    const f = fake({ chunks: [piece("x")] });
    const a = engineArgs(settings, { trainedContext: 32768 }, device, { temperature: 0.9, maxTokens: 500 });
    await loadWith(f, "BLOB", a.load, clock());
    await drain(chatWith(f, a.chat, [{ role: "user", content: "q" }]));
    return { load: f.calls.load[0][1], chat: f.calls.chat[0] };
  };
  const base = await callWith(DEFAULT_SETTINGS);
  const expected = {
    contextLength: ["load", "n_ctx", 8192], batchSize: ["load", "n_batch", 256], microBatchSize: ["load", "n_ubatch", 128], flashAttention: ["load", "flash_attn", false],
    cacheTypeK: ["load", "cache_type_k", "q8_0"], threads: ["load", "n_threads", 3], contextShift: ["load", "ctx_shift", false],
    temperature: ["chat", "temperature", 0.4], topK: ["chat", "top_k", 25], topP: ["chat", "top_p", 0.8], minP: ["chat", "min_p", 0.1],
    repeatPenalty: ["chat", "repeat_penalty", 1.2], repeatLastN: ["chat", "repeat_last_n", 32], presencePenalty: ["chat", "presence_penalty", 0.3],
    frequencyPenalty: ["chat", "frequency_penalty", 0.2], seed: ["chat", "seed", 7], maxTokens: ["chat", "max_tokens", 222],
  };
  for (const key of Object.keys(expected)) {
    const [where, arg, value] = expected[key];
    const got = await callWith({ ...DEFAULT_SETTINGS, [key]: key === "threads" ? 3 : SAMPLE[key] });
    assert.deepEqual(got[where], { ...base[where], [arg]: value }, `${key} -> ${where}.${arg}`);
    assert.deepEqual(got[where === "load" ? "chat" : "load"], base[where === "load" ? "chat" : "load"], `${key} touches only ${where}`);
  }
  // cacheTypeV is the one more setting, checked on its own (it also keeps flash attention automatic).
  const v = await callWith({ ...DEFAULT_SETTINGS, flashAttention: "off", cacheTypeV: "q4_0" });
  assert.deepEqual(v.load, { ...base.load, cache_type_v: "q4_0" });
  assert.equal(Object.keys(expected).length + 1, FIELDS.length);
});

test("a reply streams its text and hands over the engine's last timing report", async () => {
  const f = fake({ chunks: [piece("The "), { choices: [{ delta: { content: "" } }] }, { choices: [{ delta: {} }] }, { choices: [] }, piece("sea.", { predicted_per_second: 5, predicted_n: 2 }), { choices: [{ delta: { content: null } }], timings: { predicted_per_second: 6, predicted_n: 3 } }] });
  const seen = [];
  const text = await drain(chatWith(f, { stream: true, max_tokens: 5 }, [{ role: "user", content: "q" }], undefined, (t) => seen.push(t)));
  assert.equal(text, "The sea.");
  assert.deepEqual(seen, [{ predicted_per_second: 6, predicted_n: 3 }]);
  const none = [];
  await drain(chatWith(fake({ chunks: [piece("a")] }), { stream: true, max_tokens: 5 }, [], undefined, (t) => none.push(t)));
  assert.deepEqual(none, [], "no timing report, nothing handed over");
});

test("pressing stop ends a reply quietly; any other failure is thrown", async () => {
  const ac = new AbortController();
  ac.abort();
  assert.equal(await drain(chatWith(fake({ streamError: new Error("aborted") }), { stream: true, max_tokens: 5 }, [], ac.signal)), "");
  await assert.rejects(drain(chatWith(fake({ streamError: new Error("engine fell over") }), { stream: true, max_tokens: 5 }, [])), /engine fell over/);
  await assert.rejects(drain(chatWith(fake({ chatError: "no slot" }), { stream: true, max_tokens: 5 }, [])), /no slot/);
});

test("loading is timed with the clock it is given, and a failure is passed up", async () => {
  const f = fake();
  assert.deepEqual(await loadWith(f, "B", { n_ctx: 1024 }, clock(300)), { ms: 300 });
  let t = 5;
  const backwards = () => (t -= 1);
  assert.deepEqual(await loadWith(f, "B", { n_ctx: 1024 }, backwards), { ms: 0 }, "a clock that goes back never gives a negative time");
  await assert.rejects(loadWith(fake({ loadError: "Invalid cache type: x" }), "B", { n_ctx: 1024 }, clock()), /Invalid cache type/);
});

test("Test run sends the fixed prompt and reports the engine's own figures", async () => {
  const f = fake({ chunks: [piece("The sea "), piece("is blue.", { prompt_n: 12, prompt_per_second: 40.5, predicted_n: 5, predicted_per_second: 3.2, prompt_ms: 296, predicted_ms: 1560 })] });
  const ac = new AbortController();
  const r = await testRunWith(f, clock(500), ac.signal);
  assert.deepEqual(r, { ok: true, text: "The sea is blue.", ms: 500, promptTokens: 12, promptPerSecond: 40.5, replyTokens: 5, replyPerSecond: 3.2, engineTiming: true });
  assert.deepEqual(f.calls.chat, [{ messages: [{ role: "user", content: TEST_PROMPT }], abortSignal: ac.signal, stream: true, max_tokens: TEST_TOKENS, temperature: 0 }]);
  assert.equal(TEST_TOKENS, 32);
  assert.equal(TEST_PROMPT, "Reply with one short sentence about the sea.");
  assert.equal(describeTestRun(r, 4200), "loaded in 4.2 s (timed by this page); reply 3.2 tokens per second (5 tokens); reading the prompt 40.5 tokens per second (12 tokens). Speeds are the engine's own figures.");
  assert.equal(describeTestRun(r), "reply 3.2 tokens per second (5 tokens); reading the prompt 40.5 tokens per second (12 tokens). Speeds are the engine's own figures.");
});

test("Test run without timing fields says so and invents no number", async () => {
  for (const timings of [undefined, {}, { predicted_per_second: 0 }, { predicted_per_second: NaN }, { predicted_per_second: -3 }, { predicted_per_second: "fast" }, { predicted_per_second: Infinity }]) {
    const r = await testRunWith(fake({ chunks: [piece("hi", timings)] }), clock(), undefined);
    assert.equal(r.ok, true);
    assert.equal(r.engineTiming, false);
    assert.equal(r.replyPerSecond, undefined);
    assert.equal(r.text, "hi");
    assert.match(describeTestRun(r), /the engine reported no speed for this run/);
    assert.equal(/tokens per second/.test(describeTestRun(r)), false);
  }
});

test("a failed or stopped Test run is reported, not thrown", async () => {
  const bad = await testRunWith(fake({ chatError: "The model is not loaded" }), clock(), undefined);
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "The model is not loaded");
  assert.equal(describeTestRun(bad), "The test run did not finish: The model is not loaded");
  const ac = new AbortController();
  ac.abort();
  const stopped = await testRunWith(fake({ streamError: new Error("aborted") }), clock(), ac.signal);
  assert.deepEqual([stopped.ok, stopped.error], [false, "The test run was stopped."]);
  const nonError = await testRunWith({ loadModel: async () => {}, createChatCompletion: async () => { throw "plain text"; } }, clock(), undefined);
  assert.equal(nonError.error, "plain text");
});

test("the engine core goes through engineArgs and the driver, and imports wllama only on demand", () => {
  const src = readFileSync(new URL("../src/kernel/gguf-core.ts", import.meta.url), "utf8");
  assert.equal((src.match(/engineArgs\(/g) ?? []).length >= 2, true, "load and reply both use engineArgs");
  assert.equal(/\.loadModel\(|\.createChatCompletion\(/.test(src), false, "no raw engine call is left in the engine file");
  for (const fn of ["loadWith(", "chatWith(", "testRunWith("]) assert.ok(src.includes(fn), fn);
  assert.equal(/^import (?!type)[^\n]*@wllama\/wllama/m.test(src), false, "wllama is imported only on demand");
  // A model already loaded stays as it is until the person reloads it: ensure() is keyed by the name alone.
  assert.ok(src.includes("if (live?.name === name) return live.w;"));
  // The engine itself is built exactly as before settings existed.
  assert.ok(src.includes('new Wllama({ default: "/wllama/main/wllama.wasm" }, { suppressNativeLog: true, logger: LoggerWithoutDebug })'));
  assert.ok(src.includes('w.setCompat({ wasm: "/wllama/compat/wllama.wasm" })'));
  assert.equal(/\.subscribe\(/.test(src), false, "the engine never watches the settings");
  // A reload waits for a reply in progress.
  assert.equal((src.match(/A reply is being written/g) ?? []).length >= 4, true, "load, reload, unload and test run all wait for a reply in progress");
  assert.match(src, /export async function unloadNow\(\)[^}]*active > 0\) throw new Error\("A reply is being written\. Unload when it has finished\."\)/);
});

/* ---- the startup graph: the same walk as tests/shell-graph.test.mjs, from shell/Desktop.tsx ---- */
import { existsSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
function resolveSpec(from, spec) {
  let base;
  if (spec.startsWith("@/")) base = join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = normalize(join(dirname(from), spec));
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) { const p = base + ext; if (existsSync(p) && statSync(p).isFile()) return p; }
  return null;
}
const STATIC_IMPORT = /^\s*(import|export)\s+(?!type\b)(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm;
function startupFiles() {
  // The model transport loads with the first question, on its own: what it brings along counts too.
  const entries = ["src/shell/Desktop.tsx", "src/lib/useAI.ts"].map((f) => join(root, f));
  const seen = new Set(entries);
  const queue = [...entries];
  while (queue.length) {
    const f = queue.shift();
    for (const m of readFileSync(f, "utf8").matchAll(STATIC_IMPORT)) {
      const r = resolveSpec(f, m[2]);
      if (r && !seen.has(r)) { seen.add(r); queue.push(r); }
    }
  }
  return [...seen].map((p) => p.slice(root.length));
}

test("startup loads only the small GGUF door; the engine, settings model, saved settings and driver wait for first use", () => {
  const files = startupFiles();
  assert.ok(files.includes("src/kernel/gguf-engine.ts"), "sanity: the walk reaches the door, which comes with every model call");
  for (const f of ["src/kernel/gguf-core.ts", "src/kernel/gguf-state.ts", "src/lib/gguf-settings.ts", "src/lib/gguf-run.ts", "src/lib/gguf.ts", "src/shell/GgufSetup.tsx"]) {
    assert.equal(files.includes(f), false, `${f} must not be in the startup graph`);
  }
  const door = readFileSync(new URL("../src/kernel/gguf-engine.ts", import.meta.url), "utf8");
  assert.ok(door.length < 1500, `the door stays small (${door.length} bytes)`);
  assert.match(door, /await import\("\.\/gguf-core"\)/);
});

test("the screen keeps its promises in source: no file filter, 40 px targets everywhere, and a model loads only from a button", () => {
  const src = readFileSync(new URL("../src/shell/GgufSetup.tsx", import.meta.url), "utf8");
  assert.equal(/\baccept\s*=/.test(src), false, "no accept filter: iOS greys out files whose type it does not know, and .gguf is one");
  assert.ok(src.includes('const BTN = "os-btn !min-h-[40px] !min-w-[40px]'));
  assert.ok(src.includes('const FIELD = "os-input !min-h-[40px]'));
  const count = (re) => (src.match(re) ?? []).length;
  assert.equal(count(/<button\b/g), count(/\{BTN\}/g), "every button carries the 40 px rule");
  assert.equal(count(/className=\{FIELD\}/g), count(/<select\b/g) + count(/<input\b/g) - 1, "every select and input but the hidden file input carries it");
  assert.equal(count(/aria-expanded=/g) >= 2, true, "the two disclosure buttons say whether they are open");
  assert.equal(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/u.test(src), false, "no emoji");
  // Loading, reloading and the Test run are only ever started by the two button handlers.
  const handlers = src.slice(src.indexOf("const run = async"), src.indexOf("const preset = "));
  const outside = src.replace(handlers, "");
  assert.ok(handlers.length > 100 && /\bloadGguf\(/.test(handlers) && /\breloadGguf\(/.test(handlers) && /\btestRunGguf\(/.test(handlers));
  assert.equal(/\b(loadGguf|reloadGguf|testRunGguf)\(/.test(outside), false, "nothing outside the two handlers starts a load or a run");
  for (const body of src.split("useEffect(").slice(1).map((seg) => seg.slice(0, seg.indexOf("}, [")))) {
    assert.equal(/loadGguf|reloadGguf|testRunGguf|importGguf/.test(body), false, "no effect loads or runs anything");
  }
});
