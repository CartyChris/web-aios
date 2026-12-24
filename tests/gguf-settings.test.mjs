import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FIELDS, DEFAULT_SETTINGS, KV_TYPES, MAX_MODELS, GIB, OVERHEAD_BYTES, BUDGET_CAP,
  toNumber, rangeText, clampSetting, normaliseSettings, isDefaultSettings, engineArgs, diffLoadArgs, loadFailureHint,
  cacheBytes, memoryBudget, estimateMemory, safePreset, contextChoices, migrateStored, modelKey, keyIsForName,
} from "../.test-build/gguf-settings.js";
import { contextFor } from "../.test-build/gguf.js";

const MIB = 1024 ** 2;
const phone = { phone: true, isolated: false };
const computer = { phone: false, isolated: false };

/* ---- the baseline: the engine arguments from before settings existed, copied from the old gguf-engine.ts ---- */
const oldLoad = (trained, isPhone) => ({ n_ctx: contextFor(trained, isPhone) });
const oldChat = (messages, signal, opts, isPhone) => ({
  messages, stream: true, abortSignal: signal,
  ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
  max_tokens: Math.min(opts.maxTokens ?? 1024, isPhone ? 1024 : 4096),
});

test("defaults are all null, valid, and the same object shape as a normalised empty one", () => {
  assert.equal(isDefaultSettings(DEFAULT_SETTINGS), true);
  assert.deepEqual(normaliseSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS).sort(), FIELDS.map((f) => f.key).sort());
  assert.ok(Object.values(DEFAULT_SETTINGS).every((v) => v === null));
  assert.equal(FIELDS.length, 18);
});

test("default settings give exactly today's engine arguments, for every device, model and request", () => {
  for (const isPhone of [true, false]) {
    for (const trained of [undefined, 0, 512, 1024, 2048, 4096, 32768, 131072]) {
      for (const req of [{}, { temperature: 0.7 }, { temperature: 0, maxTokens: 256 }, { maxTokens: 32000 }, { temperature: 1.2, maxTokens: 800 }, { maxTokens: 1024 }]) {
        const a = engineArgs(DEFAULT_SETTINGS, { trainedContext: trained }, { phone: isPhone, isolated: false, cores: 8, memoryGb: 8 }, req);
        assert.deepEqual(a.load, oldLoad(trained, isPhone), `load phone=${isPhone} trained=${trained}`);
        const oldChatArgs = oldChat([], undefined, req, isPhone);
        delete oldChatArgs.messages;
        delete oldChatArgs.abortSignal;
        assert.deepEqual(a.chat, oldChatArgs, `chat phone=${isPhone} ${JSON.stringify(req)}`);
        assert.deepEqual(a.notes, []);
      }
    }
  }
  // Anything unusable stored or passed in is the same as no settings at all.
  for (const junk of [undefined, null, "x", 7, [], {}, { contextLength: "nope", topK: NaN }]) {
    assert.deepEqual(engineArgs(junk, {}, phone), engineArgs(DEFAULT_SETTINGS, {}, phone));
  }
});

/* ---- each setting reaches the engine argument it claims ---- */
const MAPPING = [
  ["contextLength", 4096, "load", "n_ctx", 4096],
  ["batchSize", 256, "load", "n_batch", 256],
  ["microBatchSize", 128, "load", "n_ubatch", 128],
  ["flashAttention", "off", "load", "flash_attn", false],
  ["cacheTypeK", "q8_0", "load", "cache_type_k", "q8_0"],
  ["cacheTypeV", "q4_0", "load", "cache_type_v", "q4_0"],
  ["contextShift", "on", "load", "ctx_shift", true],
  ["temperature", 0.3, "chat", "temperature", 0.3],
  ["topK", 20, "chat", "top_k", 20],
  ["topP", 0.9, "chat", "top_p", 0.9],
  ["minP", 0.05, "chat", "min_p", 0.05],
  ["repeatPenalty", 1.1, "chat", "repeat_penalty", 1.1],
  ["repeatLastN", 64, "chat", "repeat_last_n", 64],
  ["presencePenalty", 0.5, "chat", "presence_penalty", 0.5],
  ["frequencyPenalty", 0.25, "chat", "frequency_penalty", 0.25],
  ["seed", 42, "chat", "seed", 42],
  ["maxTokens", 300, "chat", "max_tokens", 300],
];

test("every setting becomes the engine argument it claims, and changes nothing else", () => {
  const base = engineArgs(DEFAULT_SETTINGS, { trainedContext: 32768 }, computer, { temperature: 0.8 });
  for (const [key, value, where, arg, expected] of MAPPING) {
    const a = engineArgs({ ...DEFAULT_SETTINGS, [key]: value }, { trainedContext: 32768 }, computer, { temperature: 0.8 });
    assert.deepEqual(a[where], { ...base[where], [arg]: expected }, `${key} -> ${where}.${arg}`);
    const other = where === "load" ? "chat" : "load";
    assert.deepEqual(a[other], base[other], `${key} must not touch ${other}`);
    assert.equal(FIELDS.find((f) => f.key === key).engine, arg, `${key} descriptor names ${arg}`);
  }
  assert.equal(MAPPING.length + 1, FIELDS.length, "threads is the one field not in this table: see the next test");
});

test("the repeat penalty goes out under the engine's own name, never the typed alias the engine ignores", () => {
  const a = engineArgs({ repeatPenalty: 1.3, repeatLastN: 128 }, {}, computer);
  assert.equal(a.chat.repeat_penalty, 1.3);
  assert.equal(a.chat.repeat_last_n, 128);
  for (const k of [...Object.keys(a.chat), ...Object.keys(a.load)]) assert.ok(!k.startsWith("penalty_"), `no ${k}`);
  assert.equal(JSON.stringify(a).includes("penalty_repeat"), false);
  // The engine has no stop list on a chat request (its typed ChatCompletionParams has none): none is offered.
  assert.equal(FIELDS.some((f) => /stop/i.test(f.key + f.engine)), false);
});

test("threads reach the engine only when the page is cross-origin isolated", () => {
  const s = { threads: 6 };
  assert.equal("n_threads" in engineArgs(s, {}, { ...computer, cores: 8 }).load, false);
  assert.match(engineArgs(s, {}, computer).notes.join(" "), /not cross-origin isolated/);
  const iso = { phone: false, isolated: true, cores: 4 };
  assert.equal(engineArgs(s, {}, iso).load.n_threads, 4, "never more than the cores");
  assert.equal(engineArgs({ threads: 2 }, {}, iso).load.n_threads, 2);
  assert.equal(engineArgs({ threads: 2 }, {}, { phone: false, isolated: true }).load.n_threads, 2, "cores unknown");
  assert.equal(engineArgs({ threads: 2 }, {}, iso).notes.length, 0);
});

test("a shortened value cache keeps flash attention automatic; a micro-batch never exceeds the batch; context stays within what was trained", () => {
  const a = engineArgs({ flashAttention: "off", cacheTypeV: "q8_0" }, {}, computer);
  assert.equal("flash_attn" in a.load, false);
  assert.equal(a.load.cache_type_v, "q8_0");
  assert.match(a.notes[0], /needs it/);
  assert.equal(engineArgs({ flashAttention: "off", cacheTypeK: "q4_0" }, {}, computer).load.flash_attn, false);
  const b = engineArgs({ batchSize: 128, microBatchSize: 512 }, {}, computer);
  assert.equal(b.load.n_ubatch, 128);
  assert.equal(b.load.n_batch, 128);
  const c = engineArgs({ contextLength: 16384 }, { trainedContext: 4096 }, computer);
  assert.equal(c.load.n_ctx, 4096);
  assert.match(c.notes[0], /4096/);
  const d = engineArgs({ maxTokens: 8000, contextLength: 2048 }, {}, computer);
  assert.equal(d.chat.max_tokens, 2048);
  assert.match(d.notes.join(" "), /Reply length limit lowered/);
});

test("a per-model temperature and reply length replace the app's; without them the app's apply, with the old caps", () => {
  assert.equal(engineArgs({ temperature: 0.1 }, {}, phone, { temperature: 1.5 }).chat.temperature, 0.1);
  assert.equal(engineArgs({}, {}, phone, { temperature: 1.5 }).chat.temperature, 1.5);
  assert.equal("temperature" in engineArgs({}, {}, phone, {}).chat, false);
  assert.equal("temperature" in engineArgs({}, {}, phone, { temperature: NaN }).chat, false);
  assert.equal(engineArgs({ maxTokens: 3000, contextLength: 4096 }, {}, phone, { maxTokens: 200 }).chat.max_tokens, 3000, "a person's own value is not capped by the phone cap");
  assert.equal(engineArgs({ maxTokens: 3000 }, {}, phone, { maxTokens: 200 }).chat.max_tokens, 2048, "but never beyond the context length");
  assert.equal(engineArgs({}, {}, phone, { maxTokens: 5000 }).chat.max_tokens, 1024);
  assert.equal(engineArgs({}, {}, computer, { maxTokens: 5000 }).chat.max_tokens, 4096);
  assert.equal(engineArgs({}, {}, computer, { maxTokens: NaN }).chat.max_tokens, 1024);
  assert.equal(engineArgs({}, {}, computer, { maxTokens: -5 }).chat.max_tokens, 1024);
});

/* ---- clamping ---- */
const RANGES = {
  contextLength: [256, 32768], maxTokens: [16, 8192], temperature: [0, 2], topK: [0, 1000], topP: [0, 1], minP: [0, 1],
  repeatPenalty: [1, 2], repeatLastN: [0, 4096], presencePenalty: [0, 2], frequencyPenalty: [0, 2], seed: [0, 2147483647],
  batchSize: [32, 4096], microBatchSize: [32, 2048], threads: [1, 64],
};

test("every number is clamped into its range, and the ranges are the ones shown", () => {
  for (const [key, [lo, hi]] of Object.entries(RANGES)) {
    const f = FIELDS.find((x) => x.key === key);
    assert.deepEqual([f.min, f.max], [lo, hi], `${key} range`);
    assert.equal(clampSetting(key, hi * 1000 + 7), hi, `${key} huge`);
    assert.equal(clampSetting(key, Number.MAX_VALUE), hi, `${key} max value`);
    assert.equal(clampSetting(key, String(hi * 1000)), hi, `${key} huge text`);
    assert.equal(clampSetting(key, lo), lo);
    assert.equal(clampSetting(key, hi), hi);
    if (key === "seed") assert.equal(clampSetting(key, -5), null, "a negative seed is random, as in the engine");
    else assert.equal(clampSetting(key, -1e9), lo, `${key} negative`);
    for (const junk of [NaN, Infinity, -Infinity, undefined, null, "", "  ", "abc", "1e999", {}, [], [1], true, () => 1, Symbol("x")]) {
      assert.equal(clampSetting(key, junk), null, `${key} junk ${String(typeof junk)}`);
    }
  }
});

test("numbers are rounded to whole numbers, steps and multiples", () => {
  assert.equal(clampSetting("topK", 40.6), 41);
  assert.equal(clampSetting("contextLength", 3000), 3072);
  assert.equal(clampSetting("contextLength", 1), 256);
  assert.equal(clampSetting("batchSize", 100), 96);
  assert.equal(clampSetting("temperature", 0.30000000000000004), 0.3);
  assert.equal(clampSetting("temperature", 0.123), 0.1);
  assert.equal(clampSetting("topP", "0,95"), 0.95, "a decimal comma works");
  assert.equal(clampSetting("repeatPenalty", "1.15"), 1.15);
  assert.equal(clampSetting("repeatPenalty", 0.2), 1);
  assert.equal(clampSetting("seed", "42"), 42);
  assert.equal(toNumber(" 7 "), 7);
  assert.equal(toNumber("0x"), null);
});

test("choices accept only the offered values; the engine's own default and unknown names become null", () => {
  assert.equal(clampSetting("flashAttention", "off"), "off");
  assert.equal(clampSetting("flashAttention", false), "off");
  assert.equal(clampSetting("flashAttention", true), null, "true means automatic in the engine");
  assert.equal(clampSetting("flashAttention", "auto"), null);
  assert.equal(clampSetting("contextShift", "ON"), "on");
  assert.equal(clampSetting("contextShift", false), "off");
  assert.equal(clampSetting("contextShift", 1), null);
  assert.deepEqual(KV_TYPES, ["q8_0", "q5_0", "q4_0"]);
  for (const k of ["cacheTypeK", "cacheTypeV"]) {
    for (const t of KV_TYPES) assert.equal(clampSetting(k, t), t);
    for (const bad of ["f16", "f32", "q4_1", "q5_1", "q2_k", "Q8_0 ", "bf16", "", "x".repeat(1000), 8, {}]) {
      const r = clampSetting(k, bad);
      assert.ok(r === null || r === "q8_0", `${k} ${String(bad).slice(0, 8)} -> ${r}`);
    }
    assert.equal(clampSetting(k, "f16"), null);
    assert.equal(clampSetting(k, "q4_1"), null, "an offered-by-engine type that is not offered here is not stored");
  }
});

test("normalise never throws, even on hostile input", () => {
  const evil = { get contextLength() { throw new Error("no"); }, topK: 5 };
  const r = normaliseSettings(evil);
  assert.equal(r.contextLength, null);
  assert.equal(r.topK, 5);
  const proxy = new Proxy({}, { get() { throw new Error("no"); }, ownKeys() { throw new Error("no"); } });
  assert.deepEqual(normaliseSettings(proxy), DEFAULT_SETTINGS);
  const mixed = normaliseSettings({ contextLength: "4096", temperature: "x", seed: -1, flashAttention: true, cacheTypeV: "q4_0", secret: "k", systemPrompt: "hi" });
  assert.deepEqual(mixed, { ...DEFAULT_SETTINGS, contextLength: 4096, cacheTypeV: "q4_0" });
  assert.equal("systemPrompt" in mixed, false);
});

/* ---- what is stored ---- */
test("stored values are repaired, trimmed and keyed by file name plus size", () => {
  assert.equal(modelKey("tiny.gguf", 123456), "tiny.gguf:123456");
  assert.equal(modelKey("tiny.gguf", NaN), "tiny.gguf:0");
  assert.equal(keyIsForName("tiny.gguf:12", "tiny.gguf"), true);
  assert.equal(keyIsForName("tiny.gguf:12x", "tiny.gguf"), false);
  assert.equal(keyIsForName("tiny.gguf.bak:12", "tiny.gguf"), false);
  for (const junk of [undefined, null, "x", 5, [], { byModel: 5 }, { byModel: [] }, { byModel: null }]) assert.deepEqual(migrateStored(junk), { byModel: {} });
  const out = migrateStored({ byModel: {
    "a.gguf:100": { contextLength: "4096", temperature: "abc", flashAttention: true, cacheTypeV: "q4_0", extra: 1 },
    "no-size": { contextLength: 4096 },
    "b.gguf:5": {},
    "c.gguf:7": "garbage",
    ["x".repeat(300) + ":1"]: { topK: 3 },
  } });
  assert.deepEqual(out, { byModel: { "a.gguf:100": { ...DEFAULT_SETTINGS, contextLength: 4096, cacheTypeV: "q4_0" } } });
  const many = { byModel: Object.fromEntries(Array.from({ length: MAX_MODELS + 10 }, (_, i) => [`m${i}.gguf:${i}`, { topK: 5 }])) };
  const kept = Object.keys(migrateStored(many).byModel);
  assert.equal(kept.length, MAX_MODELS);
  assert.equal(kept[0], "m10.gguf:10");
  assert.equal(kept.at(-1), `m${MAX_MODELS + 9}.gguf:${MAX_MODELS + 9}`);
});

test("settings are kept out of the exported profile and the backup, and hold no system prompt", () => {
  for (const f of ["src/kernel/settings.ts", "src/lib/backup.ts"]) {
    assert.equal(/gguf/i.test(readFileSync(new URL(`../${f}`, import.meta.url), "utf8")), false, `${f} must not mention the GGUF settings`);
  }
  const state = readFileSync(new URL("../src/kernel/gguf-state.ts", import.meta.url), "utf8");
  assert.match(state, /webaios\.gguf\.v1/);
  assert.match(state, /partialize: \(s\): Saved => \(\{ byModel: s\.byModel \}\)/);
  assert.equal(FIELDS.some((f) => /system|prompt|template/i.test(f.key)), false);
  assert.equal(Object.keys(DEFAULT_SETTINGS).some((k) => /system|prompt|template/i.test(k)), false);
});

/* ---- the descriptors the screen shows ---- */
test("every field is described honestly, in plain ASCII, with the right reload wording", () => {
  const groups = new Set();
  for (const f of FIELDS) {
    groups.add(f.group);
    assert.ok(f.label.length > 2 && f.help.length > 30 && f.engine, f.key);
    assert.ok(/^[\x20-\x7e]+$/.test(f.label + f.help + (f.options ?? []).map((o) => o.label).join("")), `${f.key} has only plain ASCII (no emoji)`);
    assert.equal(f.help.includes("Applies after you reload the model."), f.reload, `${f.key} reload wording`);
    assert.equal(f.help.includes("Applies to the next reply."), !f.reload, `${f.key} next-reply wording`);
    if (f.kind === "choice") assert.ok(f.options.length >= 3 || f.key === "flashAttention");
    else assert.ok(typeof f.min === "number" && typeof f.max === "number" && f.min < f.max);
  }
  assert.deepEqual([...groups].sort(), ["basic", "memory", "sampling"]);
  // The load settings that can make a load fail, and the ones nobody verified, are all labelled Experimental.
  const experimental = FIELDS.filter((f) => f.experimental).map((f) => f.key).sort();
  assert.deepEqual(experimental, ["batchSize", "cacheTypeK", "cacheTypeV", "contextShift", "flashAttention", "frequencyPenalty", "microBatchSize", "presencePenalty", "repeatLastN", "threads"]);
  assert.equal(FIELDS.find((f) => f.key === "contextLength").experimental, false);
  assert.match(FIELDS.find((f) => f.key === "maxTokens").help, /1024 on a phone and 4096 on a computer/);
});

test("the reload list and the failure hint name only what differs or was changed", () => {
  const a = engineArgs({}, { trainedContext: 8192 }, computer).load;
  assert.deepEqual(diffLoadArgs(a, a), []);
  const b = engineArgs({ contextLength: 8192, cacheTypeK: "q8_0", flashAttention: "off" }, { trainedContext: 8192 }, computer).load;
  assert.deepEqual(diffLoadArgs(a, b), ["context length 4096 to 8192", "flash attention default to off", "key cache default to q8_0"]);
  assert.deepEqual(diffLoadArgs(undefined, a), ["context length default to 4096"]);
  assert.equal(loadFailureHint({}), "");
  assert.equal(loadFailureHint({ temperature: 0.2, topK: 4 }), "", "a reply setting cannot make a load fail");
  assert.equal(loadFailureHint({ contextLength: 8192, cacheTypeV: "q4_0" }), " You changed context length, value cache precision; if that is the cause, open Advanced and press Reset to defaults.");
});

/* ---- memory ---- */
// Hand-worked: Qwen2.5-0.5B-like numbers. 24 layers, 2 cache heads, heads of 64: per token 24*2*(64*2 + 64*2) = 12288 bytes.
const qwen = { version: 3, tensors: 1, kvCount: 1, blockCount: 24, embeddingLength: 896, headCount: 14, headCountKv: 2, contextLength: 32768 };
// Llama-3.2-1B-like: 16 layers, 8 cache heads, width 2048 over 32 heads = 64: per token 16*8*256 = 32768 bytes.
const llama1b = { version: 3, tensors: 1, kvCount: 1, blockCount: 16, embeddingLength: 2048, headCount: 32, headCountKv: 8 };

test("the cache size follows the model's own layer, head and width numbers, and the cache precision", () => {
  assert.deepEqual(cacheBytes(qwen, 5e8, 2048, null, null), { bytes: 25165824, exact: true });
  assert.deepEqual(cacheBytes(qwen, 5e8, 2048, "q8_0", "q8_0"), { bytes: 13369344, exact: true });
  assert.deepEqual(cacheBytes(qwen, 5e8, 2048, "q4_0", "q4_0"), { bytes: 7077888, exact: true });
  assert.deepEqual(cacheBytes(qwen, 5e8, 2048, "q8_0", null), { bytes: 19267584, exact: true });
  assert.deepEqual(cacheBytes(llama1b, 7e8, 4096, null, null), { bytes: 134217728, exact: true });
  assert.equal(cacheBytes(llama1b, 7e8, 4000, null, null).bytes, 134217728 * 4096 / 4096, "padded to a multiple of 256: 4000 -> 4096");
  // Heads of their own size, and a different size for values.
  assert.equal(cacheBytes({ ...llama1b, blockCount: 28, headCountKv: 8, keyLength: 128, valueLength: 128 }, 1e9, 2048, null, null).bytes, 234881024);
  assert.equal(cacheBytes({ ...llama1b, blockCount: 4, headCountKv: 1, keyLength: 64, valueLength: 32 }, 1e9, 256, null, null).bytes, 4 * 1 * (64 * 2 + 32 * 2) * 256);
  // One head count per layer (some models have layers without a cache).
  assert.equal(cacheBytes({ ...llama1b, headCountKv: [2, 2, 0, 2] }, 1e9, 256, null, null).bytes, 6 * 256 * 256);
  // No head_count_kv: every head keeps a cache.
  assert.equal(cacheBytes({ version: 3, tensors: 1, kvCount: 1, blockCount: 2, embeddingLength: 128, headCount: 2 }, 1e9, 256, null, null).bytes, 2 * 2 * (64 * 2 + 64 * 2) * 256);
});

test("without the numbers the cache is a labelled rough guess from the file size", () => {
  assert.deepEqual(cacheBytes(undefined, 1e9, 2048, null, null), { bytes: 68266667, exact: false });
  assert.deepEqual(cacheBytes({ version: 3, tensors: 1, kvCount: 1, contextLength: 4096 }, 1e9, 2048, null, null), { bytes: 68266667, exact: false });
  assert.deepEqual(cacheBytes(undefined, 1e9, 2048, "q4_0", "q4_0"), { bytes: 19200000, exact: false });
  assert.equal(cacheBytes({ ...qwen, blockCount: undefined }, 1e9, 2048, null, null).exact, false, "layers missing");
  assert.equal(cacheBytes(undefined, NaN, 2048, null, null).bytes, 0);
  assert.equal(cacheBytes(undefined, -5, NaN, null, null).bytes, 0);
  assert.equal(cacheBytes(undefined, Infinity, 2048, null, null).bytes, 0);
  const nan = estimateMemory(undefined, NaN, { n_ctx: NaN }, { phone: true, isolated: false, memoryGb: NaN });
  assert.equal(/NaN|Infinity|undefined/.test(nan.text), false, nan.text);
});

test("the budget is a share of reported device memory, or a stated assumption", () => {
  assert.deepEqual(memoryBudget({ phone: true, isolated: false }), { bytes: 1.8 * GIB, basis: "assumed" });
  assert.deepEqual(memoryBudget({ phone: false, isolated: false }), { bytes: 3.8 * GIB, basis: "assumed" });
  assert.deepEqual(memoryBudget({ phone: true, isolated: false, memoryGb: 4 }), { bytes: 1.6 * GIB, basis: "reported" });
  assert.deepEqual(memoryBudget({ phone: true, isolated: false, memoryGb: 8 }), { bytes: 1.8 * GIB, basis: "capped" });
  assert.deepEqual(memoryBudget({ phone: true, isolated: false, memoryGb: 4.5 }), { bytes: 1.8 * GIB, basis: "capped" }, "exactly the ceiling is capped");
  assert.deepEqual(memoryBudget({ phone: true, isolated: false, memoryGb: 4.4 }), { bytes: 0.4 * 4.4 * GIB, basis: "reported" });
  assert.deepEqual(memoryBudget({ phone: false, isolated: false, memoryGb: 2 }), { bytes: 1 * GIB, basis: "reported" });
  assert.deepEqual(memoryBudget({ phone: false, isolated: false, memoryGb: 8 }), { bytes: 3.8 * GIB, basis: "capped" });
  assert.deepEqual(memoryBudget({ phone: false, isolated: false, memoryGb: 0 }), { bytes: 3.8 * GIB, basis: "assumed" });
  assert.deepEqual(BUDGET_CAP, { phone: 1.8 * GIB, computer: 3.8 * GIB });
});

test("the estimate adds the file, the cache and an assumed working space, and warns without blocking", () => {
  const load = { n_ctx: 2048 };
  const ok = estimateMemory(qwen, 5e8, load, phone);
  assert.equal(ok.total, 5e8 + 25165824 + 300 * MIB);
  assert.equal(OVERHEAD_BYTES, 300 * MIB);
  assert.equal(ok.level, "ok");
  assert.equal(ok.text, "About 0.78 GB in all: model file 0.47 GB, context cache 0.02 GB for 2048 tokens, working space 0.29 GB (assumed). That fits within the 1.80 GB this device can safely spare (this browser does not report its memory, so the safety limit for a phone is assumed).");
  const tight = estimateMemory(qwen, 1.2e9, load, phone);
  assert.equal(tight.level, "tight");
  assert.match(tight.text, /close to the 1\.80 GB/);
  const over = estimateMemory(qwen, 1.7e9, load, { ...phone, memoryGb: 4 });
  assert.equal(over.level, "over");
  assert.match(over.text, /more than the 1\.60 GB this device can safely spare \(40% of the 4 GB this browser reports\)/);
  assert.match(over.text, /You can still try\./);
  const capped = estimateMemory(qwen, 5e8, load, { phone: true, isolated: false, memoryGb: 16 });
  assert.equal(capped.level, "ok");
  assert.match(capped.text, /fits within the 1\.80 GB this device can safely spare \(the fixed safety limit for a phone, which is below 40% of the 16 GB this browser reports\)\./);
  assert.equal(capped.text.includes("(40% of the 16 GB"), false, "never claims 40% of 16 GB is 1.80 GB");
  assert.match(estimateMemory(qwen, 5e8, load, { phone: false, isolated: false, memoryGb: 32 }).text, /3\.80 GB this device can safely spare \(the fixed safety limit for a computer, which is below 50% of the 32 GB/);
  assert.match(estimateMemory(undefined, 1e9, load, computer).text, /context cache 0\.06 GB for 2048 tokens \(a rough guess: the stored details for this file do not include its cache size\)/);
  assert.equal(estimateMemory(qwen, 5e8, load, computer).text.includes("rough guess"), false, "an exact figure is never called a guess");
  // A smaller cache precision lowers the estimate by exactly the cache saving.
  const q = estimateMemory(qwen, 5e8, { n_ctx: 2048, cache_type_k: "q4_0", cache_type_v: "q4_0" }, phone);
  assert.equal(ok.total - q.total, 25165824 - 7077888);
  // Never throws on nonsense.
  for (const size of [NaN, -1, Infinity, 0]) assert.ok(["ok", "tight", "over"].includes(estimateMemory(undefined, size, { n_ctx: NaN }, { phone: true, isolated: false, memoryGb: NaN }).level));
});

test("the safe preset is smaller than the default on every kind of device, and is a choice, never applied by itself", () => {
  const cases = [
    [{ phone: true, isolated: false }, { contextLength: 1024, batchSize: 256, microBatchSize: 128 }],
    [{ phone: false, isolated: false, memoryGb: 4 }, { contextLength: 2048, batchSize: 256, microBatchSize: 128 }],
    [{ phone: false, isolated: false, memoryGb: 2 }, { contextLength: 2048, batchSize: 256, microBatchSize: 128 }],
    [{ phone: false, isolated: false, memoryGb: 8 }, { contextLength: 2048, batchSize: 512, microBatchSize: 256 }],
    [{ phone: false, isolated: false }, { contextLength: 2048, batchSize: 512, microBatchSize: 256 }],
  ];
  for (const [device, expected] of cases) {
    const p = safePreset(device);
    assert.deepEqual(p, expected);
    const applied = engineArgs(p, { trainedContext: 32768 }, device).load;
    assert.ok(applied.n_ctx < contextFor(32768, device.phone), "smaller context than the default");
    assert.deepEqual(applied, { n_ctx: expected.contextLength, n_batch: expected.batchSize, n_ubatch: expected.microBatchSize });
    assert.deepEqual(normaliseSettings(p), { ...DEFAULT_SETTINGS, ...p }, "valid as it stands");
  }
  assert.equal(isDefaultSettings(DEFAULT_SETTINGS), true, "nothing was applied to the defaults");
});

test("the context list offers the usual sizes up to what the model was trained for", () => {
  assert.deepEqual(contextChoices(undefined, null), [512, 1024, 2048, 4096, 8192, 16384, 32768]);
  assert.deepEqual(contextChoices(4096, null), [512, 1024, 2048, 4096]);
  assert.deepEqual(contextChoices(4096, 3072), [512, 1024, 2048, 3072, 4096]);
  assert.deepEqual(contextChoices(300, null), [256]);
  assert.deepEqual(contextChoices(NaN, undefined), [512, 1024, 2048, 4096, 8192, 16384, 32768]);
});

test("the range line under a number is the real range", () => {
  const text = (k) => rangeText(FIELDS.find((f) => f.key === k));
  assert.equal(text("temperature"), "Range 0 to 2, in steps of 0.05.");
  assert.equal(text("contextLength"), "Range 256 to 32768, in steps of 256.");
  assert.equal(text("topK"), "Range 0 to 1000.");
  assert.equal(text("batchSize"), "Range 32 to 4096, in steps of 32.");
  assert.equal(text("repeatPenalty"), "Range 1 to 2, in steps of 0.01.");
  assert.equal(text("flashAttention"), "");
  for (const f of FIELDS.filter((x) => x.kind !== "choice")) assert.ok(text(f.key).includes(`${f.min} to ${f.max}`), f.key);
});
