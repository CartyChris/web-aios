/* Media player decisions that do not need a DOM: the A-B loop, where to resume
   a file, and what a key does. Pure, so the edge cases are tested rather than
   discovered by someone scrubbing a video. */

export interface AbLoop { a: number | null; b: number | null }

/** Where playback should be after a tick at time `t`. Only a complete loop
 *  (both ends, b after a) ever jumps; a half-set loop plays normally. */
export function abNext(t: number, loop: AbLoop): number | null {
  if (loop.a === null || loop.b === null || loop.b <= loop.a) return null;
  return t >= loop.b || t < loop.a - 0.25 ? loop.a : null;
}

/** Setting A or B in turn: A, then B, then clear. Setting B before A, or at a
 *  time before A, makes the new point A instead of a loop that never plays. */
export function abCycle(t: number, loop: AbLoop): AbLoop {
  if (loop.a === null) return { a: t, b: null };
  if (loop.b === null) return t > loop.a + 0.1 ? { a: loop.a, b: t } : { a: t, b: null };
  return { a: null, b: null };
}

/** Resume position for a file, or 0. Near the start or the end is not worth
 *  resuming: the first seconds are what you would replay anyway, and resuming
 *  in the last seconds strands you at the credits. */
export function resumeAt(saved: number | undefined, duration: number): number {
  if (!saved || !Number.isFinite(saved) || !Number.isFinite(duration) || duration <= 0) return 0;
  if (saved < 5 || saved > duration - 10) return 0;
  return saved;
}

/** Where each file was left. What is saved can be anything, so only real positions are taken. */
export function readPositions(raw: string | null): Record<string, number> {
  try {
    const v: unknown = JSON.parse(raw ?? "null");
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, t]) => typeof t === "number" && Number.isFinite(t) && t >= 0)) : {};
  } catch { return {}; }
}

/** Note a position. The file goes to the end of the list, so that the ones dropped past `max` are
 *  those not played for longest, not those first played longest ago. */
export function notePosition(all: Record<string, number>, key: string, t: number, max = 200): Record<string, number> {
  const rest = Object.entries(all).filter(([k]) => k !== key);
  return Object.fromEntries([...rest, [key, Math.round(t)] as const].slice(-max));
}

const BY_NAME: Record<string, "audio" | "video"> = {
  mp3: "audio", m4a: "audio", m4b: "audio", aac: "audio", ogg: "audio", oga: "audio", opus: "audio", wav: "audio", flac: "audio",
  mp4: "video", m4v: "video", mov: "video", webm: "video", ogv: "video", mkv: "video",
};
/** What a file is. Browsers leave the type empty for kinds the system has no entry for, so then its name decides. */
export function mediaKind(name: string, type: string): "audio" | "video" | null {
  if (type) return type.startsWith("audio/") ? "audio" : type.startsWith("video/") ? "video" : null;
  return BY_NAME[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? null;
}

export type MediaAction =
  | { kind: "toggle" } | { kind: "seek"; by: number } | { kind: "mute" }
  | { kind: "rate"; by: number } | { kind: "next" } | { kind: "prev" } | { kind: "ab" };

export function keyAction(key: string, shift: boolean): MediaAction | null {
  switch (key) {
    case " ": case "k": return { kind: "toggle" };
    case "ArrowRight": return { kind: "seek", by: shift ? 30 : 5 };
    case "ArrowLeft": return { kind: "seek", by: shift ? -30 : -5 };
    case "m": return { kind: "mute" };
    case ">": return { kind: "rate", by: 0.25 };
    case "<": return { kind: "rate", by: -0.25 };
    case "n": return { kind: "next" };
    case "p": return { kind: "prev" };
    case "l": return { kind: "ab" };
    default: return null;
  }
}

export const clampRate = (r: number): number => Math.round(Math.max(0.25, Math.min(3, r)) * 100) / 100;

/** Shuffle as a bag, not a dice roll: every attached track plays once before
 *  any repeats, and the current track is never picked twice in a row. `r` is a
 *  number in [0, 1), injected so this stays pure and testable. Returns the next
 *  id and the updated played list, or null when the bag is empty and repeat is
 *  off. */
export function shuffleNext(
  ids: readonly string[],
  played: readonly string[],
  current: string | null,
  r: number,
  repeatAll: boolean,
): { id: string; played: string[] } | null {
  if (!ids.length) return null;
  let bag = ids.filter((id) => !played.includes(id) && id !== current);
  let nextPlayed = played.filter((id) => ids.includes(id));
  if (!bag.length) {
    if (!repeatAll) return null;
    // A fresh round: everything except the track that just played.
    bag = ids.length > 1 ? ids.filter((id) => id !== current) : [...ids];
    nextPlayed = [];
  }
  const pick = bag[Math.min(bag.length - 1, Math.floor(Math.max(0, r) * bag.length))];
  return { id: pick, played: [...nextPlayed, ...(current && !nextPlayed.includes(current) ? [current] : []), pick] };
}

/** Move one item in a list by `delta`, clamped to the ends. */
export function moveItem<T>(list: readonly T[], index: number, delta: number): T[] {
  const to = Math.max(0, Math.min(list.length - 1, index + delta));
  if (index < 0 || index >= list.length || to === index) return [...list];
  const out = [...list];
  const [x] = out.splice(index, 1);
  out.splice(to, 0, x);
  return out;
}
