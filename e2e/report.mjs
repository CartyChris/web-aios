// What every browser check shares: a failed one leaves a picture named after it and says what was
// on screen, and nothing is pressed while its window is still moving.
import { test as run } from "node:test";
import { launch as start } from "./browser.mjs";

const open = new Set();

/** browser.mjs's launch, remembering which pages are open so that a failure can describe them. */
export async function launch(view) {
  const b = await start(view), mine = [];
  const keep = (make) => async (opts) => { const p = await make(opts); mine.push(p); open.add(p); return p; };
  return { ...b, page: keep(b.page), desktop: keep(b.desktop), close: () => { for (const p of mine) open.delete(p); return b.close(); } };
}

/** The window in front (the whole page when there is none), and any dialog over it. */
const words = () => {
  const id = window.__aios?.stores.wm.getState().focused;
  const front = (id && document.querySelector(`[data-window-id="${id}"]`)) || document.querySelector(".app-surface") || document.body;
  return [front, ...document.querySelectorAll('[role="dialog"]:not([data-window-id])')].map((e) => e.innerText.replace(/\s*\n\s*/g, " | ").slice(0, 600));
};

async function describe(name) {
  // A page that hangs, or a tab in the background, may never answer.
  const soon = (work) => Promise.race([work, new Promise((_, no) => setTimeout(() => no(new Error("no answer from the page")), 5000).unref())]).catch((e) => `(${e.message})`);
  let n = 0;
  for (const p of open) {
    const shot = `failed-${name.replace(/\W+/g, "-").slice(0, 60)}${n++ ? `-${n}` : ""}`;
    await soon(p.shot(shot));
    console.log(`"${name}" failed. Picture: ${shot}.png\n  On screen: ${[await soon(p.run(words))].flat().join("\n  Over it: ")}\n  Page errors: ${[...p.errors, ...(p.net?.errors ?? [])].join("\n    ") || "none"}`);
  }
}

const watched = (name, body) => async (t) => {
  const part = t.test.bind(t);
  t.test = (label, ...rest) => { const fn = rest.pop(); return part(label, ...rest, watched(label, fn)); };
  try { await body(t); } catch (e) { await describe(name); throw e; }
};
/** node:test's test(name, [options], body), parts made with t.test() included. */
export const test = (name, ...rest) => { const body = rest.pop(); return run(name, ...rest, watched(name, body)); };

/** Wait until no window is opening, gliding or closing. A window opens at 86% of its size, so what is
 *  near its edge travels 40 px, and on a slow machine two looks can fall between the same two frames
 *  and find it "standing still". A press aimed then lands beside the button. */
export const settled = (p) => p.until("the windows to stop moving", () => !document.getAnimations().some((a) =>
  a.playState === "running" && a.effect?.target?.matches?.("[data-window-id]") && a.effect.getComputedTiming().endTime !== Infinity));
