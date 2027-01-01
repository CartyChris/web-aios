// Start time, downloads, memory and long tasks. Median of several fresh starts, CPU slowed 4x for the phone.
import { launch, serve, stop, say, PHONE } from "./kit.mjs";
await serve();
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
for (const [name, view, slow] of [["desktop", {}, 1], ["phone-4x", PHONE, 4]]) {
  const rows = [];
  for (let i = 0; i < 7; i++) {
    const b = await launch(view);
    const p = await b.page({ url: null });
    await p.send("Network.enable"); await p.send("Performance.enable");
    await p.send("Emulation.setCPUThrottlingRate", { rate: slow });
    await p.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__lt=[];new PerformanceObserver(l=>{for(const e of l.getEntries())__lt.push(e.duration)}).observe({type:'longtask',buffered:true});(function w(){ if(window.__aios){window.__ready=performance.now()} else setTimeout(w,5)})();new PerformanceObserver(l=>{for(const e of l.getEntries())window.__lcp=e.startTime}).observe({type:'largest-contentful-paint',buffered:true});` });
    await p.go("http://localhost:3190/"); await p.pause(4000);
    const r = await p.run(() => { const res = performance.getEntriesByType("resource"); const js = res.filter((x) => x.name.endsWith(".js")); return { ready: Math.round(window.__ready), fcp: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime), lcp: Math.round(window.__lcp ?? 0), long: Math.round(window.__lt.reduce((a, x) => a + Math.max(0, x - 50), 0)), jsFiles: js.length, jsKB: Math.round(js.reduce((a, x) => a + x.encodedBodySize, 0) / 1024), jsRawKB: Math.round(js.reduce((a, x) => a + x.decodedBodySize, 0) / 1024), jsBeforeReadyKB: Math.round(js.filter((x) => x.responseEnd < window.__ready).reduce((a, x) => a + x.encodedBodySize, 0) / 1024), dom: document.querySelectorAll("*").length }; });
    await p.send("HeapProfiler.collectGarbage");
    r.heapMB = +((await p.send("Runtime.getHeapUsage")).usedSize / 1048576).toFixed(1);
    rows.push(r); await b.close();
  }
  say(name, Object.fromEntries(Object.keys(rows[0]).map((k) => [k, med(rows.map((r) => r[k]))])));
}
stop();
