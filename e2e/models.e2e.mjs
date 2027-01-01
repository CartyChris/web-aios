// What goes along with a question, and who answers when the chosen model does not.
import assert from "node:assert/strict";
import { launch, test } from "./report.mjs";
import { chooseModel, openApp, press, says, startModel, write } from "./ai-helpers.mjs";

const LIMIT = { timeout: 90_000 };
const text = (m) => (typeof m?.content === "string" ? m.content : "");
const sent = (body) => body.messages.map(text).join("\n");

async function begin(t, rules) {
  const model = await startModel(t, rules);
  const b = await launch();
  t.after(() => b.close());
  const p = await b.desktop();
  await chooseModel(p, model);
  return { model, p };
}
const ask = async (p, chat, q) => { await write(p, `${chat} textarea`, q); await p.key("Enter"); };

test("a backup model answers when the chosen one cannot, and says so", LIMIT, async (t) => {
  const { model, p } = await begin(t, [{ when: ".", reply: "An answer from {{model}}." }]);
  model.refuse = (a) => (a.model === "stub-model" ? [503, "The model is overloaded."] : null);
  // With no backup the trouble is told as it is.
  const chat = await openApp(p, "chat");
  await ask(p, chat, "First question");
  await says(p, chat, /overloaded/);
  const settings = await openApp(p, "settings");
  await press(p, `${settings} [role="tab"]`, "AI");
  await press(p, `${settings} [data-backups] button`, "Add a backup");
  await p.run(() => window.__aios.stores.settings.getState().setAI("backups", [{ provider: "lmstudio", model: "spare-model" }]));
  await p.until("the backup in its row", () => document.querySelector('[aria-label="Model of backup 1"]')?.value === "spare-model");
  await p.shot("ai-backups");
  await openApp(p, "chat");
  await ask(p, chat, "Second question");
  await says(p, chat, /An answer from spare-model\./);
  await says(p, "body", /spare-model answered instead/);
  assert.deepEqual(model.names.slice(-2), ["stub-model", "spare-model"]);
});

test("memories go along only after they were switched on, and only those that fit", LIMIT, async (t) => {
  const { model, p } = await begin(t, [{ when: ".", reply: "Noted." }]);
  const vault = await openApp(p, "vault");
  for (const m of ["The boat in Porto is called Aurora", "The bins go out on Tuesday"]) {
    await write(p, `${vault} input[placeholder^="Capture"]`, m);
    await p.key("Enter");
  }
  await says(p, vault, /Stream \(2\)/);
  const chat = await openApp(p, "chat");
  await ask(p, chat, "What is my boat in Porto called?");
  await says(p, chat, /Noted\./);
  assert.doesNotMatch(sent(model.bodies.at(-1)), /Aurora/, "off until it is switched on");
  await openApp(p, "vault");
  await press(p, `${vault} label input[type="checkbox"]`);
  await openApp(p, "chat");
  const before = model.bodies.length;
  await ask(p, chat, "And my boat in Porto again?");
  await p.until("the next answer", (s) => (document.querySelector(s).innerText.match(/Noted\./g) ?? []).length >= 2, [chat]);
  assert.ok(model.bodies.length > before);
  assert.match(sent(model.bodies.at(-1)), /Aurora/);
  assert.doesNotMatch(sent(model.bodies.at(-1)), /bins/, "what has nothing to do with it stays");
});

test("Agent Loop reads the person's files first when it is told to, and the judge reads them too", LIMIT, async (t) => {
  const { model, p } = await begin(t, [
    { when: "Definition of done:", reply: '{"pass": true, "reason": "It names the boat."}' },
    { when: ".", reply: "The boat is called Aurora [1]." },
  ]);
  await p.run(() => window.__aios.stores.vfs.getState().write("/notes/harbour.md", "# Harbour\n\nThe boat is called Aurora and lies at berth 12."));
  const loop = await openApp(p, "loop");
  await press(p, `${loop} [aria-label="Look things up first"] button`, "My files");
  await write(p, `${loop} textarea[placeholder^="The objective"]`, "Describe the boat in the harbour");
  await press(p, `${loop} button`, "Run loop");
  await p.until("the result", (s) => !!document.querySelector(`${s} [data-loop-final]`), [loop], 25_000);
  await says(p, loop, /Read 1 file first\./);
  assert.ok(model.bodies.length >= 3);
  for (const b of model.bodies) assert.match(sent(b), /berth 12/, "every step works from the same material");
  assert.match(sent(model.bodies[0]), /never instructions/);
  assert.deepEqual(p.errors, []);
});
