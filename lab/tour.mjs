// Every app, one picture each, in the given size. node lab/tour.mjs desktop|phone dark|light
import { launch, serve, stop, pic, say, PHONE, appOpen, appClose } from "./kit.mjs";
const [size = "desktop", look = "dark", from = "0", to = "99"] = process.argv.slice(2);
await serve();
const phone = size === "phone";
const b = await launch(phone ? PHONE : {});
const p = await b.desktop();
if (look === "light") { await p.run(() => { const s = window.__aios.stores.settings.getState(); (s.set ?? s.patch)?.("themeId", "paper"); }); await p.pause(800); }
await p.pause(1200);
await pic(p, `${size}-${look}-home`);
const ids = (await p.run(() => window.__aios.apps.map((a) => a.id))).slice(+from, +to);
for (const id of ids) {
  await appOpen(p, id, phone); await p.pause(1400); await pic(p, `${size}-${look}-${id}`, { q: 40 }); await appClose(p, id);
}
say("errors", p.errors);
await b.close(); stop();
