// Main and this branch, built and started on the same machine, measured turn by turn.
import { execSync, spawn } from "node:child_process";
import { launch, serve, stop, say, PHONE } from "./kit.mjs";
const sh = (c, cwd) => execSync(c, { cwd, stdio: ["ignore", "ignore", "inherit"] });
sh("git clone --depth 1 --branch main https://github.com/CartyChris/web-aios.git /tmp/base"); sh("npm ci", "/tmp/base"); sh("npm run build", "/tmp/base");
const old = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", "3191"], { cwd: "/tmp/base", stdio: "ignore" });
await serve();
for (let i = 0; i < 60; i++) { try { if ((await fetch("http://localhost:3191/")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 300)); }
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const WATCH = `window.__lt=[];new PerformanceObserver(l=>{for(const e of l.getEntries())__lt.push(e.duration)}).observe({type:'longtask',buffered:true});(function w(){ if(window.__aios){window.__ready=performance.now()} else setTimeout(w,5)})();new PerformanceObserver(l=>{for(const e of l.getEntries())window.__lcp=e.startTime}).observe({type:'largest-contentful-paint',buffered:true});`;
const NET = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };
for (const [name, view, slow, net, rounds] of [["desktop", {}, 1, null, 9], ["phone cpu/4", PHONE, 4, null, 9], ["phone cpu/4 slow 4G", PHONE, 4, NET, 5]].filter((_, i) => String(i) === process.argv[2])) {
  const rows = { main: [], branch: [] };
  for (let i = 0; i < rounds; i++) for (const [who, port] of i % 2 ? [["main", 3191], ["branch", 3190]] : [["branch", 3190], ["main", 3191]]) {
    const b = await launch(view), p = await b.page({ url: null });
    await p.send("Network.enable"); await p.send("Emulation.setCPUThrottlingRate", { rate: slow });
    if (net) await p.send("Network.emulateNetworkConditions", net);
    await p.send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH });
    await p.go(`http://localhost:${port}/`); await p.pause(net ? 1500 : 2500);
    rows[who].push(await p.run(() => ({ ready: Math.round(window.__ready), lcp: Math.round(window.__lcp ?? 0), long: Math.round(window.__lt.reduce((a, x) => a + Math.max(0, x - 50), 0)) })));
    await b.close();
  }
  for (const who of ["main", "branch"]) say(`${name} ${who}`, Object.fromEntries(["ready", "lcp", "long"].map((k) => [k, med(rows[who].map((r) => r[k]))])));
}
old.kill(); stop(); process.exit(0);
