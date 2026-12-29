/* Replies that used to be read wrongly, and requests a model used to refuse. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { streamChat, buildRequest, ToolCallAccumulator, openAiParams, unsupportedParam, withoutParams } from "../.test-build/ai-transport.js";

const enc = new TextEncoder();
const inPieces = (text, n) => new ReadableStream({ start(c) { const b = enc.encode(text); for (let i = 0; i < b.length; i += n) c.enqueue(b.slice(i, i + n)); c.close(); } });
const sse = (...o) => o.map((x) => `data: ${JSON.stringify(x)}\n\n`).join("");
async function run(dialect, text, { n = 7, model = "m", fetchImpl = async () => new Response(inPieces(text, n)), baseUrl = "https://x.test/v1" } = {}) {
  let out = "", usage;
  const acc = new ToolCallAccumulator();
  for await (const c of streamChat({ dialect, baseUrl, apiKey: "k", model, temperature: 0.7, messages: [{ role: "user", content: "q" }], fetchImpl })) {
    out += c.delta;
    if (c.usage) usage = { inputTokens: c.usage.inputTokens || usage?.inputTokens, outputTokens: c.usage.outputTokens || usage?.outputTokens };
    acc.add(c.toolCalls);
  }
  return { out, usage, calls: acc.result().map((c) => [c.name, c.args]) };
}

test("multi-byte text split at every byte survives, as does a last frame with no blank line", async () => {
  assert.equal((await run("openai", sse({ choices: [{ delta: { content: "héllo 日本" } }] }).replace(/\n/g, "\r\n"), { n: 1 })).out, "héllo 日本");
  assert.equal((await run("openai", `${sse({ choices: [{ delta: { content: "one " } }] })}data: ${JSON.stringify({ choices: [{ delta: { content: "two" } }] })}\n`)).out, "one two");
});

test("Anthropic input tokens and Gemini thinking tokens are counted", async () => {
  const a = await run("anthropic", sse({ type: "message_start", message: { usage: { input_tokens: 52000, output_tokens: 1 } } }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }, { type: "message_stop" }));
  assert.deepEqual(a.usage, { inputTokens: 52000, outputTokens: 9 });
  const g = await run("google", sse({ candidates: [{ content: { parts: [{ text: "hi" }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 4000 } }));
  assert.deepEqual(g.usage, { inputTokens: 10, outputTokens: 4005 });
});

test("an error inside a 200 reply is raised with its reason", async () => {
  await assert.rejects(run("google", sse({ error: { code: 503, message: "The model is overloaded." } })), /overloaded/);
  await assert.rejects(run("google", sse({ promptFeedback: { blockReason: "SAFETY" } })), /SAFETY/);
  await assert.rejects(run("openai", JSON.stringify({ error: { message: "model not loaded" } }, null, 2)), /not loaded/);
  await assert.rejects(run("openai", '{"error":"no such model"}'), /no such model/);
});

test("a host that ignores streaming still gives its answer; stray text gives none", async () => {
  assert.equal((await run("openai", JSON.stringify({ choices: [{ message: { content: "whole" } }] }))).out, "whole");
  assert.equal((await run("openai", ": OPENROUTER PROCESSING\n\n")).out, "");
});

test("whole calls without an index stay apart, and pieces without one stay together", async () => {
  const call = (id, args, name) => ({ choices: [{ delta: { tool_calls: [{ ...(id ? { id } : {}), function: { ...(name ? { name } : {}), arguments: args } }] } }] });
  assert.deepEqual((await run("openai", sse(call("a", '{"p":"a"}', "read_a"), call("b", '{"p":"b"}', "read_b")))).calls, [["read_a", '{"p":"a"}'], ["read_b", '{"p":"b"}']]);
  assert.deepEqual((await run("openai", sse(call("a", '{"p":', "read_a"), call("", '"a"}'), call("a", "")))).calls, [["read_a", '{"p":"a"}']]);
});

/* ── parameters ──────────────────────────────────────────────────────────── */

test("OpenAI's own API gets its new names, and reasoning models no temperature", () => {
  for (const m of ["o4-mini", "o1", "gpt-5.2", "gpt-6-sol", "gpt-10"]) assert.deepEqual(openAiParams("openai", m), { tokens: "max_completion_tokens", temperature: false }, m);
  for (const m of ["gpt-4.1", "gpt-4o", "gpt-5-chat-latest", "chatgpt-4o-latest"]) assert.deepEqual(openAiParams("openai", m), { tokens: "max_completion_tokens", temperature: true }, m);
  assert.deepEqual(openAiParams("groq", "openai/gpt-5.2"), { tokens: "max_tokens", temperature: true });
  const body = (baseUrl, model) => JSON.parse(buildRequest({ dialect: "openai", baseUrl, apiKey: "k", model, messages: [], maxTokens: 99, temperature: 0.7 }).init.body);
  const own = body("https://api.openai.com/v1", "o4-mini");
  assert.deepEqual([own.max_completion_tokens, "max_tokens" in own, "temperature" in own], [99, false, false]);
  for (const base of ["https://openrouter.ai/api/v1", "http://localhost:1234/v1", "https://api.openai.com.evil.test/v1"]) {
    const b = body(base, "gpt-5.2");
    assert.deepEqual([b.max_tokens, b.temperature, "max_completion_tokens" in b], [99, 0.7, false], base);
  }
});

test("only an unsupported field counts, not one out of range", () => {
  const says = (message, more) => unsupportedParam(JSON.stringify({ error: { message, ...more } }));
  assert.equal(says("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", { param: "max_tokens" }), "max_tokens");
  assert.equal(says("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."), "max_tokens");
  assert.equal(says("Unsupported value: 'temperature' does not support 0.7 with this model."), "temperature");
  assert.equal(unsupportedParam("Unrecognized request argument supplied: stream_options"), "stream_options");
  assert.equal(says("max_tokens is too large: 32000. This model supports at most 8192."), null);
  assert.equal(says("The image type is not supported."), null);
  assert.equal(unsupportedParam("null"), null);
});

test("the cap is renamed for the OpenAI dialect and never dropped", () => {
  assert.equal(withoutParams('{"max_tokens":5}', ["max_tokens"], "openai"), '{"max_completion_tokens":5}');
  assert.equal(withoutParams('{"max_tokens":5,"temperature":1}', ["max_tokens", "temperature"], "anthropic"), '{"max_tokens":5}');
});

test("a refused field is dropped, the request sent once more, and the model remembered", async () => {
  const sent = [];
  const fetchImpl = async (_u, i) => {
    const b = JSON.parse(i.body); sent.push(b);
    return "temperature" in b ? new Response('{"error":{"message":"Unsupported value: temperature","param":"temperature"}}', { status: 400 }) : new Response(sse({ choices: [{ delta: { content: "ok" } }] }));
  };
  assert.equal((await run("openai", "", { fetchImpl, model: "fussy" })).out, "ok");
  assert.equal(sent.length, 2);
  await run("openai", "", { fetchImpl, model: "fussy" });
  assert.equal(sent.length, 3, "the second message goes straight through");
});

test("a model that refuses everything is asked twice, not for ever, and other errors once", async () => {
  let n = 0;
  await assert.rejects(run("openai", "", { model: "never", fetchImpl: async () => { n++; return new Response("Unsupported parameter: temperature", { status: 400 }); } }), /^Error: 400.*temperature/);
  assert.equal(n, 2);
  n = 0;
  await assert.rejects(run("openai", "", { model: "nokey", fetchImpl: async () => { n++; return new Response("bad key", { status: 401 }); } }), /bad key/);
  assert.equal(n, 1);
});
