/* The saved Forge 3D scene: reading one that may be damaged, and taking in a change made in
   another tab without losing this tab's undo steps. PURE. */
import { mergeTabs } from "./follow-tabs";
import { num, vec3 } from "./forge-schema";
import type { History } from "./undo-history";

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);

/** Objects only, each with an id no other one in the list has: edits go by id. */
function items(v: unknown, prefix: string, read: (x: Raw) => Raw): Raw[] {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v : []).filter(isRaw).map((x, i) => {
    let id = typeof x.id === "string" && x.id ? x.id : `${prefix}${i}`;
    while (seen.has(id)) id += "_";
    seen.add(id);
    return { ...read(x), id };
  });
}

const readPart = (p: Raw): Raw => ({ ...p, name: str(p.name, "Part"), shape: str(p.shape, "box"), position: vec3(p.position, [0, 0, 0]), rotation: vec3(p.rotation, [0, 0, 0]), scale: vec3(p.scale, [1, 1, 1]) });
const readEntity = (e: Raw): Raw => ({
  ...e, name: str(e.name, "Object"), assetId: typeof e.assetId === "string" ? e.assetId : null, visible: e.visible !== false,
  position: vec3(e.position, [0, 0, 0]), rotation: vec3(e.rotation, [0, 0, 0]), scale: vec3(e.scale, [1, 1, 1]), parts: items(e.parts, "p", readPart),
});
const readLight = (l: Raw): Raw => ({ ...l, name: str(l.name, "Light"), kind: l.kind === "point" ? "point" : "directional", position: vec3(l.position, [0, 5, 0]), color: str(l.color, "#ffffff"), intensity: num(l.intensity, 1), range: num(l.range, 14), on: l.on !== false });
const readEmitter = (f: Raw): Raw => ({
  ...f, name: str(f.name, "Emitter"), position: vec3(f.position, [0, 1, 0]), color: str(f.color, "#ffb347"), color2: str(f.color2, "#4a2010"),
  // The same limits a model's answer gets: a saved rate of 100000 must not lock the tab.
  rate: Math.min(200, Math.max(1, num(f.rate, 30))), life: Math.min(10, Math.max(0.1, num(f.life, 1.4))), speed: num(f.speed, 1.6), spread: num(f.spread, 0.35), size: num(f.size, 0.12), gravity: num(f.gravity, 0.6),
  blend: f.blend === "normal" ? "normal" : "add", on: f.on !== false,
});

/** A scene from storage or a file, or null when it is not one. `blank` fills what is missing. */
export function readScene<S extends object>(raw: unknown, blank: S): S | null {
  if (!isRaw(raw) || !Array.isArray(raw.entities)) return null;
  const b = blank as Raw;
  return {
    ...b, name: str(raw.name, str(b.name, "Untitled scene")), entities: items(raw.entities, "ent", readEntity), lights: Array.isArray(raw.lights) ? items(raw.lights, "lt", readLight) : b.lights, fx: items(raw.fx, "fx", readEmitter),
    gravity: num(raw.gravity, num(b.gravity, -9.81)), ambient: num(raw.ambient, num(b.ambient, 0.34)), fog: num(raw.fog, num(b.fog, 0)), sky: str(raw.sky, str(b.sky, "#93b7d8")),
  } as unknown as S;
}

/** Take in `next`, saved by another tab. Every undo step gets that tab's change too: without
 *  this, one Undo here would throw away what was built there. */
export function takeIn<T>(h: History<T>, next: T): History<T> {
  const step = (s: T) => mergeTabs(h.present, s, next) as T;
  return { past: h.past.map(step), present: next, future: h.future.map(step) };
}
