/* UI speed benchmark. Run it in the page (devtools console, or an automation tool's page
   script) on a PRODUCTION build. Same steps every time, so
   two builds can be compared. Reports:
   - drag: main-thread ms per pointer move with six apps open, and localStorage writes
   - open: ms from app:open until the app has drawn, first time and second time
   - idle: how long a message waits to run when nobody touches the page (a tap waits that long
     too). A quiet page answers in well under a millisecond; behind an animation that redraws
     every frame the wait is the length of the frame. On the phone shell (--phone in
     scripts/cdp.mjs) there are no windows to open or drag, so only this part runs. */
await (async () => {
  const A = window.__aios, wm = () => A.stores.wm.getState();
  const task = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const drawn = (id) => { const s = document.querySelector(`[data-window-id="${id}"] .app-surface`); return !!s && s.querySelectorAll("*").length > 8; };
  const open = async (app) => {
    const t = performance.now(); const id = A.open(app);
    while (!drawn(id) && performance.now() - t < 8000) await task();
    return { id, ms: +(performance.now() - t).toFixed(1) };
  };
  const lags = [];
  for (const end = performance.now() + 2000; performance.now() < end;) { const t = performance.now(); await task(); lags.push(performance.now() - t); }
  // The loop runs back to back, so the time spent over 1 ms is time the page was busy with something else.
  const total = lags.reduce((p, q) => p + q, 0), blocked = lags.filter((x) => x > 1).reduce((p, q) => p + q, 0);
  lags.sort((p, q) => p - q);
  const idle = { busyPct: Math.round((100 * blocked) / total), pingsPerSec: Math.round(lags.length / (total / 1000)), p95: +lags[Math.floor(lags.length * 0.95)].toFixed(2), max: +lags[lags.length - 1].toFixed(1) };
  if (!document.querySelector("[data-dock]")) return { shell: "phone", idle };
  wm().closeAll(); await sleep(400);
  const first = {}, second = {};
  for (const a of ["notes", "files", "tasks", "sheets", "settings", "calc"]) { first[a] = (await open(a)).ms; await sleep(250); }
  wm().closeAll(); await sleep(300);
  for (const a of ["notes", "files", "tasks", "sheets", "settings", "calc"]) { second[a] = (await open(a)).ms; await sleep(150); }

  await sleep(500); // past the window's entrance animation, which owns `transform` while it runs
  const set = Storage.prototype.setItem; let writes = 0;
  Storage.prototype.setItem = function (...x) { writes++; return set.apply(this, x); };
  const cap = Element.prototype.setPointerCapture; Element.prototype.setPointerCapture = () => {};
  const win = wm().windows.at(-1), frame = document.querySelector(`[data-window-id="${win.id}"]`), bar = frame.querySelector(".cursor-grab");
  const b = bar.getBoundingClientRect(), x0 = b.left + b.width / 2, y0 = b.top + 10, N = 120;
  const ev = (type, x, y) => bar.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y }));
  ev("pointerdown", x0, y0); await task();
  const costs = [];
  for (let i = 1; i <= N; i++) { const t = performance.now(); ev("pointermove", x0 - i, y0 + i / 3); await task(); await task(); costs.push(performance.now() - t); }
  const moved = Math.round(frame.getBoundingClientRect().left - (b.left - (bar.getBoundingClientRect().left - frame.getBoundingClientRect().left)));
  ev("pointerup", x0 - N, y0 + N / 3); await sleep(300);
  Storage.prototype.setItem = set; Element.prototype.setPointerCapture = cap;
  costs.sort((p, q) => p - q);
  const end = wm().windows.find((w) => w.id === win.id);
  return { drag: { msPerMove: +(costs.reduce((p, q) => p + q, 0) / N).toFixed(2), p95: +costs[Math.floor(N * 0.95)].toFixed(2), writes, storeMovedX: Math.round(end.x - win.x), frameMovedX: moved }, first, second, idle };
})()
