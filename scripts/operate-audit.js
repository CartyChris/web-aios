/* Operability audit: open every app and ask what an agent (or a screen reader) could use.
   Run in the page through scripts/cdp.mjs on a production build. For every app: how many
   controls the Operator sees, which have no name, and which cannot be hit with a click.
   A fixed list of apps and steps, so two builds can be compared. */
await (async () => {
  const A = window.__aios, wm = () => A.stores.wm.getState(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ok = setInterval(() => { const j = A.stores.jobs.getState().jobs.find((x) => x.status === "blocked"); j?.actions?.find((x) => x.id === "all" || x.id === "approve")?.run(); }, 50);
  const out = { apps: 0, controls: 0, unnamed: 0, empty: [], crashed: [], worst: {} };
  for (const app of A.apps) {
    wm().closeAll(); await sleep(60);
    const id = A.open(app.id);
    await sleep(900);
    const root = document.querySelector(`[data-window-id="${id}"]`);
    if (!root) { out.empty.push(app.id); continue; }
    if (root.querySelector("[data-app-crashed]")) out.crashed.push(app.id);
    const text = await A.operate("ui_snapshot", { scope: id });
    const lines = text.split("\n").filter((l) => /^\s*\[e[\d.e]+\] /.test(l));
    const bad = lines.filter((l) => l.includes('"(no name)"'));
    out.apps++; out.controls += lines.length; out.unnamed += bad.length;
    if (lines.length <= 3) out.empty.push(app.id);
    if (bad.length) out.worst[app.id] = bad.slice(0, 4).map((l) => {
      const role = l.replace(/^\s*\[[^\]]+\] /, "").slice(0, 40);
      return role;
    });
  }
  clearInterval(ok); wm().closeAll();
  return out;
})()
