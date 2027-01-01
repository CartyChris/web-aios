// node lab/desk.mjs dark|light: pictures of the desktop views
import { serve, stop, launch, pic, say, appOpen } from "./kit.mjs";
import { press } from "../e2e/ai-helpers.mjs";
const tone = process.argv[2], n = (x) => `desk-${tone}-${x}`;
await serve();
const b = await launch({ width: 1440, height: 900 }); const p = await b.desktop();
const at = (h) => { const d = new Date(); d.setHours(h, 0, 0, 0); return d.getTime(); };
if (tone === "light") await p.run(() => window.__aios.stores.settings.getState().applyTheme("paper"));
await p.run((a, c) => {
  const ev = (id, title, s, e) => ({ id, title, start: s, end: e, allDay: false, repeat: "none", color: 0, remind: null });
  localStorage.setItem("webaios.calendar.v1", JSON.stringify({ state: { events: [ev("a", "Stand-up with the team", a, a + 18e5), ev("b", "Dentist", c, c + 36e5)], alarms: [], timers: [], zones: [] }, version: 0 }));
}, at(21), at(22));
await p.reload(); await p.until("boot", () => !!window.__aios?.apps.length); await p.pause(1500);
await pic(p, n("0home"));
for (const a of ["notes", "calc", "files", "chat", "settings"]) { await appOpen(p, a); await p.pause(250); }
await p.pause(900);
await p.run(() => window.__aios.bus.emit("shell:overview")); await p.pause(900); await pic(p, n("1overview")); await p.key("Escape"); await p.pause(500);
await p.run(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "`", code: "Backquote", ctrlKey: true, bubbles: true }))); await p.pause(300); await pic(p, n("2switcher")); await p.pause(1500);
await press(p, 'button[aria-label="Quick settings"]'); await p.pause(400); await pic(p, n("3quick")); await p.key("Escape");
await press(p, 'button[title$="Show today"]'); await p.pause(400); await pic(p, n("4today")); await p.key("Escape");
await appOpen(p, "desk"); await p.pause(600); await p.run(() => { const s = window.__aios.stores.wm.getState(); s.toggleMaximize(s.focused); }); await p.pause(600); await pic(p, n("5desk"));
say("errors", p.errors ?? []); await b.close(); stop(); process.exit(0);
