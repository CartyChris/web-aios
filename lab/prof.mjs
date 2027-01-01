// Where the processor's time goes while the phone starts: self time by function and by script.
import { launch, serve, stop, say, PHONE } from "./kit.mjs";
await serve();
const fn = new Map(), ev = new Map();
for (let i = 0; i < 4; i++) {
  const b = await launch(PHONE), p = await b.page({ url: null });
  await p.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await p.send("Profiler.enable"); await p.send("Profiler.setSamplingInterval", { interval: 200 });
  await p.send("Performance.enable"); await p.send("Profiler.start");
  await p.go("http://localhost:3190/"); await p.until("ready", () => !!window.__aios);
  await p.pause(700);
  const { profile } = await p.send("Profiler.stop");
  const by = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, k) => { const n = by.get(id), c = n.callFrame, key = `${c.functionName || "(anon)"} ${c.url.split("/").pop().slice(0, 18)}:${c.columnNumber}`; fn.set(key, (fn.get(key) ?? 0) + profile.timeDeltas[k] / 1000); });
  for (const m of (await p.send("Performance.getMetrics")).metrics) if (/Duration$/.test(m.name)) ev.set(m.name, (ev.get(m.name) ?? 0) + m.value * 1000);
  await b.close();
}
say("metrics ms per start", Object.fromEntries([...ev].map(([k, v]) => [k, Math.round(v / 4)])));
say("self ms per start", [...fn].sort((a, b) => b[1] - a[1]).slice(0, 45).map(([k, v]) => `${k} ${(v / 4).toFixed(1)}`));
stop(); process.exit(0);
