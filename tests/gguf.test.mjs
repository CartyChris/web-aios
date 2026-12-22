import test from "node:test";
import assert from "node:assert/strict";
import { readGgufHeader, safeModelName, memoryAdvice, contextFor, GGUF_HEAD_BYTES } from "../.test-build/gguf.js";

// A small GGUF header built by hand, in the layout llama.cpp documents.
const enc = new TextEncoder();
function build(kvs, { version = 3, tensors = 7 } = {}) {
  const parts = [];
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); parts.push(b); };
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); parts.push(b); };
  const str = (s) => { const b = enc.encode(s); u64(b.length); parts.push(Buffer.from(b)); };
  parts.push(Buffer.from("GGUF"));
  u32(version); u64(tensors); u64(kvs.length);
  for (const [k, t, v] of kvs) {
    str(k); u32(t);
    if (t === 8) str(v);
    else if (t === 4) u32(v);
    else if (t === 9) { u32(v.inner); u64(v.items.length); for (const it of v.items) { if (v.inner === 8) str(it); else u32(it); } }
  }
  return new Uint8Array(Buffer.concat(parts));
}
const good = () => build([
  ["general.architecture", 8, "llama"],
  ["general.name", 8, "Tiny Chat"],
  ["general.file_type", 4, 15],
  ["tokenizer.ggml.tokens", 9, { inner: 8, items: ["a", "bb", "ccc"] }],
  ["llama.context_length", 4, 4096],
]);

test("reads the model facts from a header", () => {
  const r = readGgufHeader(good());
  assert.equal(r.ok, true);
  assert.deepEqual(r.info, { version: 3, tensors: 7, kvCount: 5, architecture: "llama", name: "Tiny Chat", quant: "Q4_K_M", contextLength: 4096 });
});

test("skips an array of strings and a fixed-size array to reach later keys", () => {
  const r = readGgufHeader(build([["a.nums", 9, { inner: 4, items: [1, 2, 3] }], ["general.architecture", 8, "qwen2"], ["qwen2.context_length", 4, 32768]]));
  assert.equal(r.ok && r.info.contextLength, 32768);
});

test("refuses files that are not GGUF, and unknown versions", () => {
  const html = new Uint8Array(64).fill(0x3c);
  assert.match(readGgufHeader(html).reason, /not a GGUF/);
  assert.match(readGgufHeader(new Uint8Array(8)).reason, /too small/);
  assert.match(readGgufHeader(build([], { version: 1 })).reason, /version 1/);
});

test("a header cut short still reports what it had", () => {
  const full = good();
  const cut = full.slice(0, full.length - 30);
  const r = readGgufHeader(cut);
  assert.equal(r.ok, true);
  assert.equal(r.info.architecture, "llama");
  assert.equal(r.info.contextLength, undefined);
});

test("a huge declared string or count cannot run away", () => {
  const b = Buffer.concat([Buffer.from("GGUF"), Buffer.from([3, 0, 0, 0]), Buffer.alloc(8), Buffer.from([255, 255, 255, 255, 0, 0, 0, 0]), Buffer.from([255, 255, 255, 255, 255, 255, 255, 127]), Buffer.alloc(16)]);
  const r = readGgufHeader(new Uint8Array(b));
  assert.equal(r.ok, true);
});

test("file names lose their path and control characters", () => {
  assert.equal(safeModelName("C:\\Users\\me\\tiny.gguf"), "tiny.gguf");
  assert.equal(safeModelName("../../x/y\u0007.gguf"), "y.gguf");
  assert.equal(safeModelName(""), "model.gguf");
  assert.equal(safeModelName("a".repeat(500)).length, 120);
});

test("memory advice follows the size, stricter on a phone", () => {
  const GB = 1024 ** 3;
  assert.equal(memoryAdvice(0.6 * GB, true).level, "ok");
  assert.equal(memoryAdvice(1.4 * GB, true).level, "tight");
  assert.equal(memoryAdvice(2.5 * GB, true).level, "too-big");
  assert.equal(memoryAdvice(2.5 * GB, false).level, "ok");
  assert.equal(memoryAdvice(5 * GB, false).level, "too-big");
});

test("context window is small on a phone and never above what the model was trained for", () => {
  assert.equal(contextFor(undefined, true), 2048);
  assert.equal(contextFor(131072, false), 4096);
  assert.equal(contextFor(1024, true), 1024);
  assert.ok(GGUF_HEAD_BYTES >= 1 << 20);
});

const llama = (extra) => build([["general.architecture", 8, "llama"], ...extra]);

test("reads the numbers that size the attention cache", () => {
  const r = readGgufHeader(llama([
    ["llama.block_count", 4, 16], ["llama.embedding_length", 4, 2048], ["llama.attention.head_count", 4, 32],
    ["llama.attention.head_count_kv", 4, 8], ["llama.attention.key_length", 4, 64], ["llama.attention.value_length", 4, 64], ["llama.context_length", 4, 131072],
  ]));
  assert.deepEqual(r.info, { version: 3, tensors: 7, kvCount: 8, architecture: "llama", contextLength: 131072, blockCount: 16, embeddingLength: 2048, headCount: 32, headCountKv: 8, keyLength: 64, valueLength: 64 });
});

test("cache heads given per layer are read as a list", () => {
  const r = readGgufHeader(llama([["llama.attention.head_count_kv", 9, { inner: 4, items: [2, 2, 0, 2] }], ["llama.block_count", 4, 4]]));
  assert.deepEqual(r.info.headCountKv, [2, 2, 0, 2]);
  assert.equal(r.info.blockCount, 4, "a key after the list is still read");
});

test("a list that is too long or not numbers is skipped and later keys are still read", () => {
  const long = readGgufHeader(llama([["llama.attention.head_count_kv", 9, { inner: 4, items: new Array(1100).fill(1) }], ["llama.block_count", 4, 9]]));
  assert.equal(long.info.headCountKv, undefined);
  assert.equal(long.info.blockCount, 9);
  const words = readGgufHeader(llama([["llama.attention.head_count_kv", 9, { inner: 8, items: ["a", "b"] }], ["llama.block_count", 4, 9]]));
  assert.equal(words.info.headCountKv, undefined);
  assert.equal(words.info.blockCount, 9);
});

test("zeros, another architecture's keys and a cut-short header add nothing wrong", () => {
  const r = readGgufHeader(llama([["llama.block_count", 4, 0], ["qwen2.block_count", 4, 24], ["llama.attention.head_count", 4, 0]]));
  assert.equal("blockCount" in r.info, false);
  assert.equal("headCount" in r.info, false);
  const full = llama([["llama.block_count", 4, 16], ["llama.embedding_length", 4, 2048]]);
  const cut = readGgufHeader(full.slice(0, full.length - 6));
  assert.equal(cut.ok, true);
  assert.equal(cut.info.blockCount, 16);
  assert.equal("embeddingLength" in cut.info, false);
});
