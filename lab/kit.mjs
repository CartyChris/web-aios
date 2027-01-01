// Lab helpers: start the server and the stub, print small pictures into the log.
import { spawn } from "node:child_process";
import { launch } from "../e2e/browser.mjs";
export { launch };
export const PHONE = { width: 402, height: 874, mobile: true };
const kids = [];
export async function serve() {
  kids.push(spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", "3190"], { stdio: ["ignore", "ignore", "inherit"] }));
  for (let i = 0; i < 120; i++) { try { if ((await fetch("http://localhost:3190/")).ok) return; } catch {} await new Promise((r) => setTimeout(r, 300)); }
  throw new Error("no server");
}
export const stop = () => kids.forEach((k) => k.kill());
export async function pic(p, name, { q = 50 } = {}) {
  const d = (await p.send("Page.captureScreenshot", { format: "jpeg", quality: q })).data;
  const n = Math.ceil(d.length / 60000);
  for (let i = 0; i < n; i++) console.log(`@@IMG ${name} ${i + 1}/${n} ${d.slice(i * 60000, (i + 1) * 60000)}`);
}
export const say = (k, v) => console.log(`@@SAY ${k} ${typeof v === "string" ? v : JSON.stringify(v)}`);
export const appOpen = async (p, id, phone) => { await p.run((app, ph) => { if (ph) window.__aios.bus.emit("app:open", { appId: app }); else window.__aios.open(app); }, id, !!phone); };
export const appClose = (p, id) => p.run((app) => { const wm = window.__aios.stores.wm.getState(); for (const w of wm.windows.filter((x) => x.appId === app)) wm.close(w.id); }, id);
