/** Motion that carries meaning: where a window came from, where it went. Everything here is
 *  Web Animations on transform and opacity, so it runs on the compositor, never blocks input
 *  (the state has already changed when the animation starts) and skips when motion is off. */

export interface Rect { x: number; y: number; w: number; h: number }

export function motionOn(): boolean {
  if (typeof document === "undefined") return false;
  const d = document.documentElement.dataset;
  return d.motion !== "0" && d.windowAnim !== "none" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The last press, so a window can grow out of the icon that opened it. */
let press = { x: 0, y: 0, at: -1e9 };
export function notePress(x: number, y: number) { press = { x, y, at: performance.now() }; }

/** transform-origin for a window opening now, or null when nothing was just pressed. */
export function windowOrigin(r: Rect): string | null {
  if (performance.now() - press.at > 700) return null;
  return `${Math.round(press.x - r.x)}px ${Math.round(press.y - r.y)}px`;
}

/** From one rectangle to another (snap, maximize, tile). */
export function glide(el: HTMLElement, from: Rect, to: Rect) {
  if (!motionOn()) return;
  el.animate([
    { transformOrigin: "0 0", transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.w / to.w}, ${from.h / to.h})` },
    { transformOrigin: "0 0", transform: "none" },
  ], { duration: 190, easing: "cubic-bezier(.2,.85,.25,1)" });
}

const dockIcon = (appId: string) => document.querySelector<HTMLElement>(`[data-dock] [data-app-id="${CSS.escape(appId)}"]`);

/** A stand-in for a window that has just gone: it falls into the dock, or fades where it was. */
export function farewell(r: Rect, appId: string, minimized: boolean) {
  if (!motionOn()) return;
  const g = document.createElement("div");
  g.className = "glass";
  g.setAttribute("aria-hidden", "true");
  Object.assign(g.style, { position: "fixed", left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, borderRadius: "var(--radius)", pointerEvents: "none", zIndex: "8900", background: "var(--panel-solid)" });
  document.body.append(g);
  const t = minimized ? dockIcon(appId)?.getBoundingClientRect() : undefined;
  // No dock icon to aim at: leave downwards.
  const cx = t ? t.left + t.width / 2 : innerWidth / 2, cy = t ? t.top + t.height / 2 : innerHeight;
  const a = minimized
    ? g.animate([
        { transform: "none", opacity: 0.9 },
        { transform: `translate(${cx - r.x - r.w / 2}px, ${cy - r.y - r.h / 2}px) scale(${40 / r.w}, ${40 / r.h})`, opacity: 0.15 },
      ], { duration: 240, easing: "cubic-bezier(.5,0,.75,.6)" })
    : g.animate([{ transform: "none", opacity: 0.75 }, { transform: "scale(.95)", opacity: 0 }], { duration: 130, easing: "ease-out" });
  a.onfinish = a.oncancel = () => g.remove();
}

/** The dock icon hops when its app opens. */
export function hop(appId: string) {
  if (!motionOn()) return;
  dockIcon(appId)?.animate([
    { translate: "0 0" }, { translate: "0 -14px", easing: "cubic-bezier(.3,0,.6,1)" }, { translate: "0 0" }, { translate: "0 -5px" }, { translate: "0 0" },
  ], { duration: 460, easing: "cubic-bezier(.2,.8,.4,1)" });
}

/** Confetti, for things worth it: a game won, a record, a secret found. */
export function celebrate(x = innerWidth / 2, y = innerHeight / 3) {
  if (!motionOn()) return;
  const cs = getComputedStyle(document.documentElement);
  const colors = ["--accent", "--accent2", "--ok", "--warn", "--danger"].map((v) => cs.getPropertyValue(v).trim() || "#67e8f9");
  const cv = document.createElement("canvas");
  cv.width = innerWidth; cv.height = innerHeight;
  cv.setAttribute("aria-hidden", "true");
  Object.assign(cv.style, { position: "fixed", inset: "0", pointerEvents: "none", zIndex: "9990" });
  const c = cv.getContext("2d");
  if (!c) return;
  document.body.append(cv);
  const bits = Array.from({ length: 130 }, (_, i) => {
    const a = Math.random() * Math.PI * 2, v = 4 + Math.random() * 9;
    return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 5, r: Math.random() * 6, s: 4 + Math.random() * 6, c: colors[i % colors.length] };
  });
  const t0 = performance.now();
  const draw = (t: number) => {
    const age = (t - t0) / 1900;
    c.clearRect(0, 0, cv.width, cv.height);
    if (age >= 1) { cv.remove(); return; }
    c.globalAlpha = Math.min(1, 2 - 2 * age);
    for (const b of bits) {
      b.x += b.vx; b.y += b.vy; b.vy += 0.28; b.vx *= 0.985; b.r += 0.18;
      c.save(); c.translate(b.x, b.y); c.rotate(b.r); c.fillStyle = b.c;
      c.fillRect(-b.s / 2, -b.s / 4, b.s, (b.s / 2) * Math.abs(Math.cos(b.r * 1.7)) + 1);
      c.restore();
    }
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}
