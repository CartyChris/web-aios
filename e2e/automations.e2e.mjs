// Automations against a scripted model: set one up from a starter, run it, answer its question,
// and see that nothing runs while the switch is off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { launch } from "./browser.mjs";
import { startModel, chooseModel, openApp, reload, press, write, says } from "./ai-helpers.mjs";

const LIMIT = { timeout: 120_000 };
const RULES = [
  { when: "^Result of day_brief", reply: '{"final":"Start with the harbour report."}' },
  { when: "^Result of write_file:\\s+Wrote", reply: '{"final":"The list is saved."}' },
  { when: "The user denied this action", reply: '{"final":"Then I left it alone."}' },
  { when: "my calendar and my tasks", reply: '{"tool":"day_brief","args":{}}' },
  { when: "shopping list", reply: JSON.stringify({ tool: "write_file", args: { path: "/notes/shopping.md", content: "Milk" } }) },
];
async function setUp(t) {
  const model = await startModel(t, RULES);
  // Wide enough that the notifications at the right edge never lie over the window.
  const b = await launch({ width: 1700, height: 950 });
  t.after(() => b.close());
  const p = await b.desktop();
  await chooseModel(p, model);
  return { p, model };
}
const notes = (p, name) => p.run((n) => Object.values(window.__aios.stores.vfs.getState().nodes).filter((x) => x.path.startsWith(`/notes/${n}`)).map((x) => x.content), name);
/** Change the saved automation, as time going by would have. */
const patch = (p, armed, late) => p.run((on, ms) => {
  const s = window.__aios.stores.triggers;
  s.setState({ armed: on, triggers: s.getState().triggers.map((t) => ({ ...t, settledAt: Date.now() - ms })) });
}, armed, late);
const HOUR = 3_600_000;

test("a morning plan from a starter: switched off it cannot run, switched on it writes the note and the history shows it", LIMIT, async (t) => {
  const { p, model } = await setUp(t), win = await openApp(p, "automations");
  await press(p, `${win} button`, "Morning plan");
  await says(p, win, /What to do/i);
  await p.shot("automations-editor");
  await press(p, `${win} button`, "Create");
  await says(p, win, /Morning plan\s+Weekdays at 08:00\. Next: /);
  await says(p, win, /Automations are off/);
  assert.equal(await p.run((s) => [...document.querySelectorAll(`${s} button`)].find((x) => x.textContent.trim() === "Run now").disabled, win), true);
  assert.equal(model.names.length, 0);

  await press(p, `${win} button`, "Run automations");
  await says(p, win, /Automations are on/);
  await press(p, `${win} [data-automation] button`, "Run now");
  await says(p, `${win} [data-automation]`, /Done/);
  await press(p, `${win} button`, "History (1)");
  await says(p, `${win} [data-how="done"]`, /Done[\s\S]*no cost/);
  await p.shot("automations-history");
  const [note] = await notes(p, "Morning plan");
  assert.equal(note, "# Morning plan\n\nStart with the harbour report.\n");
  await press(p, `${win} button`, "Open note");
  await p.until("Notes to show the plan", () => [...document.querySelectorAll("[data-window-id] textarea")].some((x) => x.value.includes("Start with the harbour report.")));
  assert.equal(await p.run(() => document.querySelector('[role="dialog"][aria-label="AIOS Chat"]')), null, "the visible chat stayed closed");
});

test("an automation that wants to write a file asks: Deny leaves no file, Approve writes it", LIMIT, async (t) => {
  const { p } = await setUp(t), win = await openApp(p, "automations");
  await press(p, `${win} button`, "Run automations");
  await press(p, `${win} button`, "Start from nothing");
  await write(p, `${win} input[aria-label="Name"]`, "Shopping");
  await write(p, `${win} textarea[aria-label="What to do"]`, "Save my shopping list");
  await press(p, `${win} button`, "Create");
  for (const [answer, files, said] of [["Deny", [], /Then I left it alone\./], ["Approve", ["Milk"], /The list is saved\./]]) {
    await press(p, `${win} [data-automation] button`, "Run now");
    await says(p, `${win} [data-automation]`, /Needs your OK: Write \/notes\/shopping\.md \(4 chars\)/);
    assert.deepEqual(await notes(p, "shopping.md"), [], "nothing is written before the answer");
    await p.shot(`automations-asks-${answer.toLowerCase()}`);
    await press(p, `${win} [data-automation] button`, answer);
    await says(p, `${win} [data-automation]`, /Done/);
    assert.deepEqual(await notes(p, "shopping.md"), files);
    await p.until("the answer to be kept", (re) => new RegExp(re).test(window.__aios.stores.triggers.getState().triggers[0].runs[0].text), [said.source]);
  }
});

test("by the clock: off, nothing runs; on, what is due runs; what was missed is offered", LIMIT, async (t) => {
  const { p, model } = await setUp(t), win = await openApp(p, "automations");
  await press(p, `${win} button`, "Morning plan");
  await press(p, `${win} button`, "Create");
  await p.run(() => window.__aios.stores.triggers.setState((s) => ({ triggers: s.triggers.map((t) => ({ ...t, match: "every:1h" })) })));
  await says(p, win, /Every hour/);

  await patch(p, false, HOUR + 5000);
  await reload(p);
  await p.until("five seconds to go by", () => performance.now() > 5000);
  assert.equal(model.names.length, 0, "it was due, and nothing ran");
  assert.deepEqual(await notes(p, "Morning plan"), []);

  await patch(p, true, HOUR + 5000);
  await reload(p);
  await p.until("the plan to be written by itself", () => Object.keys(window.__aios.stores.vfs.getState().nodes).some((x) => x.startsWith("/notes/Morning plan")));
  assert.equal(model.names.length, 2);

  await patch(p, true, HOUR * 1.5);
  await reload(p);
  const at = await openApp(p, "automations");
  await says(p, at, /1 automation was due while the app was closed/);
  await p.shot("automations-missed");
  assert.equal(model.names.length, 2, "it did not run by itself");
  await press(p, `${at} button`, "Run them");
  await p.until("a second note", () => Object.keys(window.__aios.stores.vfs.getState().nodes).filter((x) => x.startsWith("/notes/Morning plan")).length === 2);
  assert.doesNotMatch(await p.run((s) => document.querySelector(s).innerText, at), /was due while/);
});
