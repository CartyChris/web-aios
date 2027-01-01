import { launch, serve, stop, say } from "./kit.mjs";
await serve(); const b = await launch({}); const p = await b.page({ url: null }); await p.go("http://localhost:3190/"); await p.pause(7000);
const r = await p.run(() => performance.getEntriesByType("resource").filter((x) => x.name.endsWith(".js")).map((x) => [x.name.split("/").pop().slice(0, 8), Math.round(x.encodedBodySize / 1024), Math.round(x.startTime), x.initiatorType].join(":")));
say("n", r.length); for (let i = 0; i < r.length; i += 12) say("js", r.slice(i, i + 12).join(" "));
await b.close(); stop(); process.exit(0);
