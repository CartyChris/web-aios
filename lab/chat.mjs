// node lab/chat.mjs desktop|phone dark|light
import { serve, stop, launch, pic, say, PHONE } from "./kit.mjs";
import { startModel, chooseModel, write, press, says } from "../e2e/ai-helpers.mjs";
const [, , where, tone] = process.argv, phone = where === "phone", n = (x) => `chat-${where}-${tone}-${x}`;
await serve();
const MD = "Here is the plan for **Friday**.\n\n| Time | What | Where |\n|---|---|---|\n| 09:00 | Stand-up | Room 2 |\n| 11:30 | Review the budget | Home |\n| 15:00 | Call with Ana | Phone |\n\n1. Print the agenda\n2. Book the room\n   - ask for a screen\n\n```js\nconst left = tasks.filter((t) => !t.done); // what is open\nconsole.log(`${left.length} to go`);\n```";
const model = await startModel({ after() {} }, [
  { when: "Result of list_files", reply: JSON.stringify({ final: "You have 3 notes. The newest is **plan.md**." }) },
  { when: "Result of write_file", reply: JSON.stringify({ final: "Saved." }) },
  { when: "my notes", reply: '{"tool":"list_files","args":{"dir":"/"}}' },
  { when: "save it", reply: '{"tool":"write_file","args":{"path":"/notes/friday.md","content":"Friday"}}' },
  { when: "plan", reply: JSON.stringify({ final: MD, panel: { type: "choices", options: [{ label: "Save it to Notes", reply: "save it" }, { label: "Make it shorter", reply: "shorter" }] } }) },
  { when: ".", reply: '{"final":"Sure."}' },
]);
const b = await launch(phone ? PHONE : { width: 1280, height: 800 });
const p = await b.desktop();
if (tone === "light") await p.run(() => window.__aios.stores.settings.getState().applyTheme("paper"));
await chooseModel(p, model);
const P = '[role="dialog"][aria-label="AIOS Chat"]';
await p.pause(600);
await press(p, 'button[aria-label="AIOS Chat"]').catch((e) => say("open", e.message));
await p.pause(900); await pic(p, n("1empty"));
const ask = async (t) => { await write(p, `${P} textarea`, t); await press(p, `${P} button`, "Send to AIOS Chat"); };
await ask("What are my notes?"); await says(p, P, /newest is/); await p.pause(300); await pic(p, n("2notes"));
await ask("Make a plan for Friday"); await says(p, P, /Print the agenda/); await p.pause(400); await pic(p, n("3answer"));
await press(p, `${P} button`, "Save it to Notes"); await says(p, P, /Needs your OK/); await p.pause(300); await pic(p, n("4ask"));
await press(p, `${P} button`, "Approve"); await says(p, P, /Saved\./);
say("turns", model.asked.map((a) => a.turns));
if (!phone) { await press(p, `${P} button`, "Make AIOS Chat larger"); await p.pause(300); await pic(p, n("5wide")); }
await press(p, `${P} button`, "New chat"); await ask("hello"); await says(p, P, /Sure\./); await pic(p, n("6new"));
say("turns", model.asked.map((a) => a.turns)); say("errors", p.errors ?? []);
await b.close(); stop(); process.exit(0);
