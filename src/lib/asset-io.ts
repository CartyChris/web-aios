/* Asset Studio's library, from a file or from storage: every asset that comes out of here can be
   drawn and edited. One with tags that were not a list used to be saved and then stop the app
   from opening at all. PURE. */
import { PART_SHAPES, type PartShape } from "./forge-ops";
import { num, vec3 } from "./forge-schema";

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const pick = <T extends string>(v: unknown, from: readonly T[], d: T): T => (from.includes(v as T) ? (v as T) : d);
const named = (v: unknown, d: string) => (typeof v === "string" ? v.slice(0, 200) : d);

const KINDS = ["prop", "character", "structure", "light", "puzzle", "weapon", "vehicle", "fx"] as const;
const BODIES = ["static", "dynamic", "kinematic"] as const, COLLIDERS = ["box", "sphere", "capsule", "mesh", "none"] as const;
const MAX_PARTS = 1000;

export interface SafePart { id: string; name: string; shape: PartShape; position: [number, number, number]; rotation?: [number, number, number]; scale?: [number, number, number]; color?: string; metalness?: number; roughness?: number; emissive?: string; opacity?: number }
export interface SafeAsset {
  id: string; name: string; kind: (typeof KINDS)[number]; icon: string; tags: string[];
  physics: { bodyType: (typeof BODIES)[number]; collider: (typeof COLLIDERS)[number]; mass: number; friction: number; restitution: number; solid: boolean };
  parts: SafePart[]; updatedAt: number;
}

/** `id`, or the first `id_2`, `id_3` that is free. The ids given out are added to `taken`. */
function free(id: string, taken: Set<string>): string {
  let out = id;
  for (let n = 2; taken.has(out); n++) out = `${id}_${n}`;
  taken.add(out);
  return out;
}

/** Unlike sanitizeParts, nothing here is dropped for its numbers: this also reads work in
 *  progress, such as a part whose width is 0 because someone is halfway through typing 0.5. */
function readPart(p: Raw, i: number, taken: Set<string>): SafePart {
  const out: SafePart = { id: free(typeof p.id === "string" && p.id ? p.id : `p${i + 1}`, taken), name: named(p.name, `Part ${i + 1}`), shape: pick(p.shape, PART_SHAPES, "box"), position: vec3(p.position, [0, 0, 0]) };
  if (p.rotation !== undefined) out.rotation = vec3(p.rotation, [0, 0, 0]);
  if (p.scale !== undefined) out.scale = vec3(p.scale, [1, 1, 1]);
  for (const k of ["color", "emissive"] as const) if (typeof p[k] === "string") out[k] = p[k].slice(0, 40);
  for (const k of ["metalness", "roughness", "opacity"] as const) if (typeof p[k] === "number" && Number.isFinite(p[k])) out[k] = p[k];
  return out;
}

export function readAsset(raw: unknown, taken: Set<string>): SafeAsset | null {
  if (!isRaw(raw) || !Array.isArray(raw.parts)) return null;
  const ph = isRaw(raw.physics) ? raw.physics : {}, parts = new Set<string>();
  return {
    id: free(typeof raw.id === "string" && raw.id ? raw.id : "asset", taken), name: named(raw.name, "Asset"), kind: pick(raw.kind, KINDS, "prop"), icon: named(raw.icon, "assets"),
    tags: (Array.isArray(raw.tags) ? raw.tags : []).filter((t): t is string => typeof t === "string").slice(0, 40),
    physics: { bodyType: pick(ph.bodyType, BODIES, "dynamic"), collider: pick(ph.collider, COLLIDERS, "box"), mass: num(ph.mass, 1), friction: num(ph.friction, 0.5), restitution: num(ph.restitution, 0.1), solid: ph.solid !== false },
    parts: raw.parts.filter(isRaw).slice(0, MAX_PARTS).map((p, i) => readPart(p, i, parts)), updatedAt: num(raw.updatedAt, 0),
  };
}

export function readAssets(list: unknown, used: Iterable<string> = []): SafeAsset[] {
  const taken = new Set(used);
  return (Array.isArray(list) ? list : []).map((x) => readAsset(x, taken)).filter((a): a is SafeAsset => a !== null);
}
