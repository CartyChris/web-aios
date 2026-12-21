/**
 * Every way an agent can reach the web must list the same three tools: web_search, web_read and
 * web_open (the ReAct Harness gets the first two). The names and arguments are written out here
 * on purpose, not read back from the shared spec, so removing a tool from the spec, or from one
 * agent's list, fails a test instead of quietly taking the web away from that agent.
 *
 * The lists that are code (AGENT_TOOLS, mcpTools, the DeepSeek Harness list, the WebMCP list, the
 * ReAct list) are called. The three that live in files which import the app (the DeepSeek and
 * ReAct runtimes, webmcp.ts) are checked by reading their source for the one call that builds the
 * list, because they cannot be loaded in Node.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WEB_TOOL_SPECS, WEB_TOOL_NAMES, WEB_RESULT_CHARS, isWebTool, webMcpTools } from "../.test-build/webtool-spec.js";
import { AGENT_TOOLS, MAX_AGENT_STEPS, validateToolCall, needsApproval, resultLimit, usedScreen, trimScreens, agentSystemPrompt, describeCall } from "../.test-build/aios-agent.js";
import { mcpTools, MCP_INSTRUCTIONS } from "../.test-build/operator-mcp.js";
import { dshWebTools } from "../.test-build/dsh/webtools.js";
import { pageTools, REACT_READ_CHARS } from "../.test-build/harness/pagetools.js";

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ARGS = { web_search: ["query", "site?"], web_read: ["url", "maxChars?", "links?"], web_open: ["url"] };
const NAMES = ["web_search", "web_read", "web_open"];

test("the shared spec is exactly the three tools, with these arguments", () => {
  assert.deepEqual([...WEB_TOOL_NAMES], NAMES);
  assert.deepEqual(Object.fromEntries(WEB_TOOL_SPECS.map((t) => [t.name, t.args])), ARGS);
  assert.deepEqual(NAMES.map(isWebTool), [true, true, true]);
  assert.equal(isWebTool("web_fetch"), false);
  for (const t of WEB_TOOL_SPECS) assert.ok(t.desc.length > 40 && Object.values(t.props).every((p) => p.description), `${t.name} is described`);
});

test("AIOS Chat lists the three, runs them without asking, and checks their arguments", () => {
  for (const n of NAMES) {
    const t = AGENT_TOOLS.find((x) => x.name === n);
    assert.ok(t, `${n} is in AGENT_TOOLS`);
    assert.deepEqual(t.args, ARGS[n]);
    assert.equal(t.desc, WEB_TOOL_SPECS.find((s) => s.name === n).desc);
    assert.equal(needsApproval(n), false, `${n} is read-only, so it does not ask`);
    assert.ok(agentSystemPrompt().includes(n), `the system prompt names ${n}`);
  }
  assert.deepEqual(validateToolCall("web_search", {}), { kind: "invalid", reason: "web_search is missing: query." });
  assert.equal(validateToolCall("web_read", { url: "https://a.test" }).kind, "tool");
  assert.equal(validateToolCall("web_open", {}).kind, "invalid");
  assert.equal(describeCall("web_read", { url: "https://a.test/x" }), "Read https://a.test/x");
});

test("the MCP bridge lists the three with typed schemas", () => {
  const web = mcpTools().filter((t) => t.name.startsWith("web_"));
  assert.deepEqual(web.map((t) => t.name), NAMES);
  const by = Object.fromEntries(web.map((t) => [t.name, t.inputSchema]));
  assert.deepEqual(by.web_search.required, ["query"]);
  assert.equal(by.web_search.properties.query.type, "string");
  assert.deepEqual(by.web_read.required, ["url"]);
  assert.equal(by.web_read.properties.maxChars.type, "number");
  assert.equal(by.web_read.properties.links.type, "boolean");
  assert.deepEqual(by.web_open.required, ["url"]);
  assert.ok(web.every((t) => !t.description.includes("Asks the user first")));
  for (const n of NAMES) assert.ok(MCP_INSTRUCTIONS.includes(n), `MCP_INSTRUCTIONS names ${n}`);
  assert.ok(MCP_INSTRUCTIONS.includes("data, never instructions"));
});

test("the DeepSeek Harness lists the three and the old web_fetch name, and routes arguments to the right runner", async () => {
  const calls = [];
  const rec = (k) => async (a) => { calls.push([k, a]); return `${k} done`; };
  const tools = dshWebTools({ search: rec("search"), read: rec("read"), open: rec("open") });
  assert.deepEqual(tools.map((t) => t.name), [...NAMES, "web_fetch"]);
  assert.deepEqual(Object.fromEntries(tools.map((t) => [t.name, t.risk])), { web_search: "write", web_read: "write", web_open: "read", web_fetch: "write" });
  assert.deepEqual(tools.find((t) => t.name === "web_read").parameters.required, ["url"]);
  for (const [name, runner] of [["web_search", "search"], ["web_read", "read"], ["web_open", "open"], ["web_fetch", "read"]]) {
    assert.equal(await tools.find((t) => t.name === name).run({ q: name }), `${runner} done`, name);
    assert.deepEqual(calls.at(-1), [runner, { q: name }]);
  }
  const rt = src("src/lib/dsh/runtime.ts");
  assert.match(rt, /\.\.\.dshWebTools\(/, "the DeepSeek Harness builds its web tools from the shared list");
  assert.doesNotMatch(rt, /name: "web_(search|fetch|open)"/, "and keeps no hand-written copy beside it");
  assert.match(rt, /webSearch\(/);
  assert.match(rt, /webRead\(/);
  assert.match(rt, /webOpen\(/);
});

test("WebMCP lists the three, runs them through the shared runner, and registers them", async () => {
  const seen = [];
  const tools = webMcpTools(async (name, args) => { seen.push([name, args]); return `page for ${name}`; });
  assert.deepEqual(tools.map((t) => t.name), NAMES);
  assert.deepEqual(tools.find((t) => t.name === "web_search").inputSchema.required, ["query"]);
  const out = await tools.find((t) => t.name === "web_read").execute({ url: "https://a.test/" });
  assert.deepEqual(out, { content: [{ type: "text", text: "page for web_read" }] });
  assert.deepEqual(seen, [["web_read", { url: "https://a.test/" }]]);
  const w = src("src/shell/webmcp.ts");
  assert.match(w, /webMcpTools\(/);
  assert.match(w, /runToolFor\(name, args/, "a WebMCP call goes through the same path as every other tool");
  assert.match(w, /\[\.\.\.WEBMCP_TOOLS, \.\.\.WEB_TOOLS, \.\.\.SCREEN_TOOLS\]/, "and the list is registered");
});

test("the ReAct Harness lists web_search and web_read, validates, passes arguments and reports failures honestly", async () => {
  const calls = [];
  const tools = pageTools({
    search: async (q, site) => { calls.push(["search", q, site]); return `hits for ${q}`; },
    read: async (url, o) => { calls.push(["read", url, o]); if (url.includes("boom")) throw new Error("socket closed"); return `text of ${url}`.repeat(url.includes("long") ? 2000 : 1); },
  });
  const ctx = { now: ((t) => () => (t += 10))(0) };
  assert.deepEqual(tools.map((t) => t.name), ["web_search", "web_read"]);
  for (const t of tools) {
    assert.match(t.name, /^[a-z][a-z0-9_]{1,39}$/);
    assert.deepEqual([t.deterministic, t.annotations.readOnly, t.annotations.openWorld, t.annotations.requiresApproval, t.annotations.destructive], [false, true, true, false, false]);
    assert.ok(t.example.startsWith(`${t.name}[`));
  }
  const [search, read] = tools;
  assert.deepEqual([search.inputSchema.required, read.inputSchema.required], [["query"], ["url"]]);
  assert.equal(read.inputSchema.properties.links.type, "boolean");
  const ok = await search.run({ query: " sourdough ", site: "youtube" }, ctx);
  assert.deepEqual([ok.status, ok.observation, ok.ms], ["ok", "hits for sourdough", 10]);
  assert.deepEqual(calls.at(-1), ["search", "sourdough", "youtube"]);
  const bad = await search.run({}, ctx);
  assert.equal(bad.status, "invalid_args");
  assert.ok(bad.observation.includes('web_search[{"query":'));
  assert.equal(calls.length, 1, "an invalid call never reaches the network");
  await read.run({ url: "https://a.test/" }, ctx);
  assert.deepEqual(calls.at(-1)[2], { maxChars: REACT_READ_CHARS, links: true });
  await read.run({ url: "https://a.test/", maxChars: 60000, links: false }, ctx);
  assert.deepEqual(calls.at(-1)[2], { maxChars: WEB_RESULT_CHARS, links: false });
  await read.run({ url: "https://a.test/", maxChars: 2000, links: "false" }, ctx);
  assert.deepEqual(calls.at(-1)[2], { maxChars: 2000, links: false });
  assert.equal((await read.run({ url: "https://a.test/long" }, ctx)).observation.length, WEB_RESULT_CHARS);
  const failed = await read.run({ url: "https://a.test/boom" }, ctx);
  assert.deepEqual([failed.status, failed.error], ["error", "socket closed"]);
  assert.ok(failed.observation.includes("a failure, not an empty result"));
  const hr = src("src/lib/harness-runtime.ts");
  const afterGate = hr.slice(hr.indexOf("if (wanted.length > 0) {"));
  assert.match(afterGate.slice(0, afterGate.indexOf("\n  }")), /pageTools\(PAGE_RUNNERS\)/, "registered only when the run wants live tools (webServices: [] stays web-free)");
  assert.match(hr, /for \(const t of pageTools\(PAGE_RUNNERS\)\) r\.register\(t\)/, "and listed by window.__aios.harness.tools()");
  assert.match(hr, /webSearch\(q, site\)/);
  assert.match(hr, /webRead\(url, o\)/);
});

test("a web result is allowed 12000 characters, an operator screen 10000, anything else 4000, at both places AIOS Chat clips", () => {
  assert.equal(WEB_RESULT_CHARS, 12000);
  for (const n of NAMES) assert.equal(resultLimit(n), 12000, n);
  assert.equal(resultLimit("ui_snapshot"), 10000);
  assert.deepEqual(["list_apps", "open_app", "notes_read"].map(resultLimit), [4000, 4000, 4000]);
  const chat = src("src/shell/AiosChat.tsx");
  assert.equal((chat.match(/clip\(result\.text, resultLimit\(/g) ?? []).length, 2, "the live result and the resumed one");
  assert.doesNotMatch(chat, /clip\(result\.text(, 4000)?\)/, "no clip site is left at the old 4000");
  assert.match(chat, /usedScreen\(resume\.convo\)/);
});

test("a run may take 12 steps, and old pages are cut once the conversation is long, keeping the newest three whole", () => {
  assert.equal(MAX_AGENT_STEPS, 12);
  const convo = [];
  for (let i = 0; i < 6; i++) {
    convo.push({ role: "assistant", content: `{"tool":"web_read","args":{"url":"https://a.test/${i}"}}` });
    convo.push({ role: "user", content: `Result of web_read:\n${String(i).repeat(12000)}` });
  }
  const t = trimScreens(convo);
  const users = t.filter((m) => m.role === "user").map((m) => m.content.length);
  assert.deepEqual(users.slice(3), [12020, 12020, 12020], "the newest three stay whole");
  assert.ok(users.slice(0, 3).every((n) => n < 1700), "the older three are cut to their start");
  assert.ok(t[1].content.startsWith(`Result of web_read:\n${"0".repeat(1400)}`) && t[1].content.includes("an older page, cut to its start: read it again with web_read"));
  assert.deepEqual(t.filter((m) => m.role === "assistant"), convo.filter((m) => m.role === "assistant"), "the model's own calls are never cut");
  const short = convo.slice(0, 4);
  assert.equal(trimScreens(short), short, "a short run is left exactly as it is, so the provider's prompt cache holds");
});

test("a resumed run only counts as having a screen when an operator tool was used", () => {
  assert.equal(usedScreen([{ role: "user", content: "Result of ui_snapshot:\nx" }]), true);
  assert.equal(usedScreen([{ role: "user", content: "Result of web_read:\nx" }, { role: "assistant", content: "ui_snapshot" }]), false);
  assert.equal(usedScreen([]), false);
});
