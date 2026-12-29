// The AI apps against a scripted model: what they send, what they show, and what is still there
// after a window closes or the page reloads. No real provider is ever contacted.
import assert from "node:assert/strict";
import { launch, test } from "./report.mjs";
import { startModel, chooseModel, openApp, reload, press, write, says, wordsIn, count, recordRequests, eventually } from "./ai-helpers.mjs";

/** A desktop with the scripted model chosen. Wide enough that the notifications at the right
 *  edge never lie over a window. */
async function setUp(t, rules) {
  const model = await startModel(t, rules);
  const b = await launch({ width: 1700, height: 950 });
  t.after(() => b.close());
  const p = await b.desktop();
  await chooseModel(p, model);
  return { b, p, model };
}
const LIMIT = { timeout: 90_000 };

/* ── AIOS Chat ───────────────────────────────────────────────────────────── */

const PANEL = '[role="dialog"][aria-label="AIOS Chat"]';
const askAios = async (p, text) => { await write(p, `${PANEL} textarea`, text); await press(p, `${PANEL} button`, "Send to AIOS Chat"); };
const fileAt = (p, path) => p.run((x) => window.__aios.stores.vfs.getState().read(x)?.content ?? null, path);

test("AIOS Chat asks before it writes a file: Approve writes it, Deny writes nothing", LIMIT, async (t) => {
  const call = (path, content) => JSON.stringify({ tool: "write_file", args: { path, content } });
  const { p } = await setUp(t, [
    { when: "Result of write_file:\\s+Wrote", reply: '{"final":"The file is saved."}' },
    { when: "The user denied this action", reply: '{"final":"Then I left it alone."}' },
    { when: "first plan", reply: call("/notes/first-plan.md", "Water the plants") },
    { when: "second plan", reply: call("/notes/second-plan.md", "Sell the plants") },
  ]);
  await press(p, 'button[aria-label="AIOS Chat"]');

  await askAios(p, "Save my first plan");
  await says(p, PANEL, /Needs your OK: Write \/notes\/first-plan\.md/);
  assert.equal(await fileAt(p, "/notes/first-plan.md"), null, "nothing is written before the answer");
  await p.shot("ai-approval");
  await press(p, `${PANEL} button`, "Approve");
  await says(p, PANEL, /The file is saved\./);
  assert.equal(await fileAt(p, "/notes/first-plan.md"), "Water the plants");

  await askAios(p, "Save my second plan");
  await says(p, PANEL, /Needs your OK: Write \/notes\/second-plan\.md/);
  await press(p, `${PANEL} button`, "Deny");
  await says(p, PANEL, /Then I left it alone\./);
  assert.equal(await fileAt(p, "/notes/second-plan.md"), null);
});

test("AIOS Chat shows a final answer that has code with braces in it", LIMIT, async (t) => {
  const { p } = await setUp(t, [
    { when: "That reply was not usable", reply: '{"final":"The app refused the answer."}' },
    { when: ".", reply: JSON.stringify({ final: "Use this:\n```js\nfunction area(side) { return { size: side * side }; }\n```" }) },
  ]);
  await press(p, 'button[aria-label="AIOS Chat"]');
  await askAios(p, "How do I work out an area?");
  await says(p, PANEL, /The app refused the answer|function area/);
  await p.shot("ai-code-answer");
  assert.match(await wordsIn(p, PANEL), /function area\(side\) \{ return \{ size: side \* side \}; \}/);
});

test("AIOS Chat offers a run that a reload cut off, and finishes it", LIMIT, async (t) => {
  const { p, model } = await setUp(t, [{ when: "tallest tree", reply: '{"final":"It is a redwood."}' }]);
  model.hold = () => true;
  await press(p, 'button[aria-label="AIOS Chat"]');
  await askAios(p, "Which is the tallest tree?");
  await eventually("the model to be asked", () => model.held.length === 1);

  await reload(p);
  await says(p, `${PANEL} [data-aios-resume]`, /A run was cut off at step 1: \S*Which is the tallest tree\?/);
  assert.doesNotMatch(await wordsIn(p, PANEL), /Failed to fetch|Stopped/, "being cut off is not a failure");
  await p.shot("ai-resume-offer");
  model.hold = null;
  await press(p, `${PANEL} [data-aios-resume] button`, "Resume from step 1");
  await says(p, PANEL, /It is a redwood\./);
  assert.equal(await count(p, `${PANEL} [data-aios-resume]`), 0, "a finished run is not offered");
  assert.equal(model.names.length, 2);
});

/* ── Chat ────────────────────────────────────────────────────────────────── */

const BOX = 'textarea[aria-label="Message"]';
const askChat = async (p, chat, text) => { await write(p, `${chat} ${BOX}`, text); await p.key("Enter"); };

test("Chat keeps both versions of an edited question, also after a reload", LIMIT, async (t) => {
  const { p } = await setUp(t, [
    { when: "largest planet", reply: "Jupiter is the one." },
    { when: "smallest planet", reply: "Mercury is the one." },
  ]);
  const chat = await openApp(p, "chat");
  await askChat(p, chat, "Which is the largest planet?");
  await says(p, chat, /Jupiter is the one\./);

  await press(p, `${chat} [data-turn-id] button`, "Edit");
  await write(p, `${chat} textarea[aria-label="Edit message"]`, "Which is the smallest planet?");
  await press(p, `${chat} button`, "Edit and branch");
  await says(p, chat, /Mercury is the one\./);
  await says(p, chat, /Version 2 of 2/);
  assert.doesNotMatch(await wordsIn(p, chat), /Jupiter/, "the first answer belongs to the other version");
  await p.shot("ai-chat-version-2");

  const first = async () => {
    await press(p, `${chat} button`, "Previous version");
    await says(p, chat, /Version 1 of 2/);
    // The question itself, not the thread's name in the sidebar, which is the same words.
    await says(p, `${chat} [data-turn-id]`, /Which is the largest planet\?/);
    await says(p, chat, /Jupiter is the one\./);
    assert.doesNotMatch(await wordsIn(p, chat), /Mercury/);
  };
  await first();
  await reload(p);
  assert.equal(await openApp(p, "chat"), chat, "the window is back");
  await says(p, chat, /Version 1 of 2/);
  await press(p, `${chat} button`, "Next version");
  await says(p, `${chat} [data-turn-id]`, /Which is the smallest planet\?/);
  await says(p, chat, /Mercury is the one\./);
  await first();
});

test("Chat compares two models and goes on with the chosen one", LIMIT, async (t) => {
  const { p, model } = await setUp(t, [
    { when: "red planet", reply: "Mars, says {{model}}." },
    { when: "how far", reply: "Very far, says {{model}}." },
  ]);
  const chat = await openApp(p, "chat");
  await press(p, `${chat} button`, "Compare models");
  await askChat(p, chat, "Which is the red planet?");
  await says(p, `${chat} [aria-label="Answer from stub-model"]`, /Mars, says stub-model\./);
  await says(p, `${chat} [aria-label="Answer from local-model"]`, /Mars, says local-model\./);
  await p.shot("ai-compare");
  await press(p, `${chat} [aria-label="Answer from local-model"] button`, "Continue with this one");
  await p.until("the columns to close", (s) => !document.querySelector(s), [`${chat} [aria-label="Answers to compare"]`]);
  await says(p, chat, /Which is the red planet\?[\s\S]*Mars, says local-model\./);
  assert.doesNotMatch(await wordsIn(p, chat), /says stub-model/, "only the chosen answer is in the thread");

  await askChat(p, chat, "And how far is it?");
  await says(p, chat, /Very far, says local-model\./);
  assert.deepEqual(model.names.slice().sort(), ["local-model", "local-model", "stub-model"]);
});

test("Chat still has the finished answers after a reload, before one was chosen", LIMIT, async (t) => {
  const { p, model } = await setUp(t, [{ when: "red planet", reply: "Mars, says {{model}}." }]);
  model.hold = () => model.names.at(-1) === "local-model";
  const chat = await openApp(p, "chat");
  await press(p, `${chat} button`, "Compare models");
  await askChat(p, chat, "Which is the red planet?");
  const [stub, local] = ["stub-model", "local-model"].map((m) => `${chat} [aria-label="Answer from ${m}"]`);
  await says(p, stub, /Mars, says stub-model\.[\s\S]*Done/);
  await says(p, local, /Writing/);

  await reload(p);
  assert.equal(await openApp(p, "chat"), chat, "the window is back");
  await says(p, stub, /Mars, says stub-model\.[\s\S]*Done/);
  await says(p, local, /Stopped/);
  await p.shot("ai-compare-reloaded");
  await press(p, `${stub} button`, "Continue with this one");
  await p.until("the columns to close", (s) => !document.querySelector(s), [`${chat} [aria-label="Answers to compare"]`]);
  await says(p, `${chat} [data-turn-id]`, /Which is the red planet\?/);
  await says(p, chat, /Mars, says stub-model\./);
  assert.equal(model.names.length, 2, "nothing was asked again");
});

test("a used-up budget stops a cloud model before anything is sent, and not a local one", LIMIT, async (t) => {
  const { b, p, model } = await setUp(t, [{ when: ".", reply: "Still working for free." }]);
  const chat = await openApp(p, "chat");
  const budget = (spentUsd) => p.run((spent) => {
    const { setAI } = window.__aios.stores.settings.getState();
    setAI("provider", "openai"); setAI("model", "gpt-5.2"); setAI("budgetUsd", 0.01); setAI("spentUsd", spent);
  }, spentUsd);
  const question = "Is a cent enough for this?";
  const sent = await recordRequests(b);
  const left = () => sent.filter((r) => {
    const { protocol, hostname, pathname } = new URL(r.url);
    return pathname.startsWith("/api/ai") || r.body.includes(question) || (/^http/.test(protocol) && hostname !== "localhost" && hostname !== "127.0.0.1");
  });

  // One cent is left: two long answers might cost more than that.
  await budget(0);
  await press(p, `${chat} button`, "Compare models");
  await askChat(p, chat, question);
  await says(p, chat, /These answers could cost up to about \$[\d.]+ together, and \$0\.0100 of your AI budget is left/);
  assert.equal(await p.run((s) => document.querySelector(s).value, `${chat} ${BOX}`), question, "the question is still in the box");
  await press(p, `${chat} button`, "Stop comparing");

  // Nothing is left.
  await budget(0.01);
  await press(p, `${chat} button`, "Send");
  await says(p, chat, /AI budget of \$0\.01 reached\. Raise it in Settings/);
  await p.shot("ai-budget");
  await p.pause(800);
  assert.deepEqual(left(), [], "nothing left the page");
  assert.equal(model.names.length, 0);

  await chooseModel(p, model);
  await askChat(p, chat, question);
  await says(p, chat, /Still working for free\./);
  // The same recorder sees this one, so the empty list above means something.
  assert.ok(left().some((r) => r.url.startsWith(model.url)), "the local request was recorded");
});

/* ── Agent Loop ──────────────────────────────────────────────────────────── */

test("Agent Loop runs on without its window, and resumes after a reload without repeating rounds", LIMIT, async (t) => {
  const PLAN = "Write four lines about the harbour.", DRAFT = "Boats at rest, no title.", VERDICT = '{"pass":false,"reason":"It has no title."}';
  const { p, model } = await setUp(t, [
    { when: "Result produced:", reply: VERDICT },
    { when: "The step to carry out:", reply: DRAFT },
    { when: "^Objective:", reply: PLAN },
  ]);
  const acting = (m) => m.includes("The step to carry out:");
  /** A request made in this round: it carries one lesson for every round before it. */
  const inRound = (n, m) => !m.includes("Result produced:") && (m.match(/^\d+\. Iteration \d+ failed/gm) ?? []).length === n - 1;
  const rounds = (win) => p.run((s) => [...document.querySelectorAll(`${s} .os-chip`)].map((c) => c.textContent).filter((x) => /^Iteration \d$/.test(x)), win);
  model.delay = 150;
  model.hold = (m) => inRound(2, m) && !acting(m);

  let loop = await openApp(p, "loop");
  await write(p, `${loop} textarea[placeholder^="The objective"]`, "A short poem about a harbour, with a title");
  assert.equal(await p.run((s) => document.querySelector(s).value, `${loop} input[aria-label="Max iterations"]`), "4");
  await press(p, `${loop} button`, "Run loop");
  await eventually("round 2 to begin", () => model.held.length === 1);
  await press(p, `${loop} button`, "Close");
  await p.until("the window to close", (s) => !document.querySelector(s), [loop]);

  model.hold = (m) => inRound(3, m) && acting(m);
  model.release();
  await eventually("round 3 to begin with no window open", () => model.held.length === 1);
  loop = await openApp(p, "loop");
  await says(p, loop, /Iteration 3 · acting/);
  await says(p, `${loop} [data-loop-live]`, /Write four lines about the harbour\./);
  assert.deepEqual(await rounds(loop), ["Iteration 1", "Iteration 2"]);
  assert.equal(await count(p, `${loop} [data-loop-resume]`), 0, "a run that is going is not offered again");
  await p.shot("ai-loop-live");

  await reload(p);
  loop = await openApp(p, "loop");
  const offer = `${loop} [data-loop-resume]`;
  await says(p, offer, /stopped after round 2 of 4[\s\S]*Round 3 was cut off/, 25_000);
  await p.shot("ai-loop-offer");
  await eventually("the cut-off request to end", () => model.held.length === 0);
  model.hold = null;
  await press(p, `${offer} button`, "Resume from round 3");
  await p.until("the result", (s) => !!document.querySelector(s), [`${loop} [data-loop-final="best-attempt"]`], 25_000);
  assert.deepEqual(await rounds(loop), ["Iteration 1", "Iteration 2", "Iteration 3", "Iteration 4"]);
  assert.equal(await count(p, offer), 0, "a finished run is not offered");

  // Round 3 was planned twice, because the reload cut it off between its plan and its draft.
  const answered = (reply) => model.asked.filter((r) => r.reply === reply).length;
  assert.deepEqual({ plans: answered(PLAN), drafts: answered(DRAFT), verdicts: answered(VERDICT) }, { plans: 5, drafts: 4, verdicts: 4 });
});

/* ── Harness ─────────────────────────────────────────────────────────────── */

const HARNESS_RULES = [
  { when: "Thought 1:$", reply: 'This needs a product.\nAction 1: calc[{"expression":"19 * 23"}]' },
  { when: "Observation 1: [^\\n]*437[\\s\\S]*Thought 2:$", reply: "The tool gave the product.\nAction 2: finish[The room is 437.]" },
];

test("Harness: a person sends a run back and turns it into a test that is kept", LIMIT, async (t) => {
  const { p } = await setUp(t, HARNESS_RULES);
  const app = await openApp(p, "harness");
  const field = async (root, label, text) => {
    // Its label is the text around it, so mark the box that label belongs to.
    await p.until(`a box labelled ${label}`, (s, l) => {
      const box = [...document.querySelectorAll(`${s} label`)].find((x) => x.firstElementChild?.textContent === l)?.querySelector("input");
      if (box) box.dataset.e2e = l;
      return !!box;
    }, [root, label]);
    if (text !== undefined) await write(p, `${root} [data-e2e="${label}"]`, text);
    return p.run((s) => document.querySelector(s).value, `${root} [data-e2e="${label}"]`);
  };
  const golden = () => p.run((s) => Number([...document.querySelectorAll(`${s} button`)].map((b) => /^Golden set \((\d+)\)$/.exec(b.textContent.trim())?.[1]).find(Boolean)), app);
  const before = await golden();

  await write(p, `${app} textarea`, "What is the area of a room of 19 by 23 metres?");
  // The first tab is called Run as well.
  await press(p, `${app} button[data-variant="primary"]`, "Run");
  await says(p, app, /The room is 437\./);
  await says(p, app, /Finished, not decided yet[\s\S]*2 steps/);

  const form = `${app} [data-harness-signoff]`;
  await says(p, form, /Did this achieve the objective\?/);
  await p.shot("ai-harness-signoff");
  await field(form, "Your name", "Dana Reed");
  await press(p, `${form} button`, "Send back");
  await says(p, `${form} [role="alert"]`, /Say what is wrong with it before you send it back/);
  await field(form, "Note (needed to send back)", "The unit is missing");
  await press(p, `${form} button`, "Send back");
  await p.until("the form to close", (s) => !document.querySelector(s), [form]);
  await says(p, app, /Dana Reed: The unit is missing/);
  await says(p, app, /Did not pass/);

  await press(p, `${app} button`, "Turn into a test");
  const make = `${app} [role="group"][aria-label="Turn into a test"]`;
  await field(make, "What was wrong", "No unit on the area");
  await field(make, "The right answer must contain", "square metres");
  assert.equal(await field(make, "Your name"), "Dana Reed", "the name is typed once");
  await press(p, `${make} button`, "Add to the golden set");
  await says(p, app, /In the golden set as "Regression: No unit on the area"/);
  assert.equal(await golden(), before + 1);

  await press(p, `${app} button`, /^Receipts \(1\)$/);
  await press(p, `${app} button`, "Read the trace");
  await says(p, app, /The tool gave the product\./);

  await reload(p);
  assert.equal(await openApp(p, "harness"), app);
  assert.equal(await golden(), before + 1);
  await press(p, `${app} button`, /^Golden set/);
  await says(p, app, /Regression: No unit on the area\s+from a failure/i);
  await p.shot("ai-harness-golden");
});

/* ── Agent Swarm ─────────────────────────────────────────────────────────── */

test("Agent Swarm finishes with a verdict, and a poor synthesis fails it", LIMIT, async (t) => {
  const { p, model } = await setUp(t, [
    { when: "plan B[\\s\\S]*Agent responses:", reply: "Fine." },
    { when: "Agent responses:", reply: `The agents disagree about the cost. ${"The Blue Team shows more evidence for its side than the Red Team does. ".repeat(4)}` },
    { when: ".", reply: "It depends on the bridge, and here is why." },
  ]);
  const swarm = await openApp(p, "swarm");
  const box = `${swarm} textarea`;
  await write(p, box, "Should the town follow plan A for the bridge?");
  await press(p, `${swarm} button`, "Launch 3 agents");
  await says(p, swarm, /Met its definition of done[\s\S]*score 100%/);
  await says(p, swarm, /The agents disagree about the cost\./);
  assert.equal(((await wordsIn(p, swarm)).match(/It depends on the bridge/g) ?? []).length, 3, "every agent's answer is shown");
  assert.equal(model.asked.length, 4, "three agents and one synthesis");
  await p.shot("ai-swarm");

  await write(p, box, "Should the town follow plan B for the bridge?");
  await press(p, `${swarm} button`, "Launch 3 agents");
  await says(p, swarm, /Did NOT meet its definition of done/);
});

/* ── AI Studio ───────────────────────────────────────────────────────────── */

test("AI Studio: a build outlives a change of tab, runs in the preview, and survives a reload", LIMIT, async (t) => {
  const page = `<!doctype html><html><head><title>Tide clock</title></head><body><h1>Tide clock</h1><script>
// A frame in a process of its own runs its script before it is told its size.
new ResizeObserver(([heading], watch) => {
  const box = heading.target.getBoundingClientRect();
  if (box.width > 0 && box.height > 0) { console.log("heading drawn: true"); watch.disconnect(); }
}).observe(document.querySelector("h1"));
</script></body></html>`;
  const { p, model } = await setUp(t, [{ when: "tide clock", reply: `Here it is.\n\n\`\`\`html\n${page}\n\`\`\`` }]);
  model.hold = () => true;
  const studio = await openApp(p, "studio");
  const prompt = `${studio} input[aria-label="What to build"]`;
  await write(p, prompt, "a tide clock for the harbour");
  await press(p, `${studio} button[data-variant="primary"]`, "Build");
  await eventually("the model to be asked", () => model.held.length === 1);
  await says(p, studio, /Building…/);

  await press(p, `${studio} button`, /^Library \(/);
  await p.until("the Library to take the place of the build", (s) => document.querySelector(s).getBoundingClientRect().width === 0, [prompt]);
  await press(p, `${studio} button`, "Build");
  await says(p, studio, /Building…/);
  assert.equal(model.held.length, 1, "the same request is still going");
  model.release();

  const runs = async () => {
    await p.until("the preview to show", (s) => document.querySelector(s)?.getBoundingClientRect().height > 100, [`${studio} iframe[title="Live preview"]`]);
    await press(p, `${studio} button[aria-expanded]`, "Console");
    // Said by the built page itself, from inside the frame.
    await says(p, studio, /heading drawn: true/);
  };
  await runs();
  await says(p, studio, /index\.html/);
  await p.shot("ai-studio");

  await reload(p);
  assert.equal(await openApp(p, "studio"), studio);
  await says(p, studio, /index\.html[\s\S]*This is the project you had open last/);
  assert.equal(await p.run((s) => document.querySelector(s).value, prompt), "a tide clock for the harbour");
  await press(p, `${studio} button`, "Run the preview");
  await runs();
  assert.equal(model.asked.length, 1, "nothing was built again");
});

/* ── Observatory ─────────────────────────────────────────────────────────── */

test("Observatory lists every model call with how long it took", LIMIT, async (t) => {
  const { p, model } = await setUp(t, [{ when: ".", reply: "An answer long enough to count as one." }]);
  model.delay = 300;
  const chat = await openApp(p, "chat");
  for (const [i, q] of ["First question", "Second question"].entries()) {
    await askChat(p, chat, q);
    await p.until(`answer ${i + 1}`, (s, n) => (document.querySelector(s).innerText.match(/An answer long enough/g) ?? []).length === n, [chat, i + 1]);
  }
  const app = await openApp(p, "observatory");
  await says(p, app, /2 model calls/);
  const rows = await p.run((s) => [...document.querySelectorAll(`${s} button`)].map((r) => r.innerText.replace(/\s+/g, " ").trim()).filter((x) => x.startsWith("lmstudio")), app);
  assert.equal(rows.length, 2);
  for (const r of rows) assert.ok(Number(/^lmstudio · stub-model (\d+\.\d\d)s$/.exec(r)?.[1]) >= 0.3, `a duration is shown: ${r}`);
  await press(p, `${app} button`, /^lmstudio · stub-model/);
  await says(p, app, /duration: [\d.]+s[\s\S]*An answer long enough/);
  await p.shot("ai-observatory");
});
