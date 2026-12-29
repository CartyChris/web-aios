/* Beats: a sixteen-step drum machine's timing and file format. PURE. */

export const STEPS = 16;
export const TRACKS = [
  { id: "kick", name: "Kick", color: "#ff6b81" }, { id: "snare", name: "Snare", color: "#f9c74f" }, { id: "clap", name: "Clap", color: "#ff9f45" }, { id: "hat", name: "Hat", color: "#80ed99" },
  { id: "open", name: "Open", color: "#4cc9f0" }, { id: "tom", name: "Tom", color: "#5b8cff" }, { id: "bass", name: "Bass", color: "#b388ff" }, { id: "bell", name: "Bell", color: "#f38bd6" },
] as const;
/** Each step is 0 off, 1 on, 2 accented. */
export interface Beat { name: string; bpm: number; swing: number; grid: number[][]; vol: number[]; mute: boolean[] }

const row = (s: string) => Array.from({ length: STEPS }, (_, i) => (s[i] === "X" ? 2 : s[i] === "x" ? 1 : 0));
const beat = (name: string, bpm: number, swing: number, ...rows: string[]): Beat => ({ name, bpm, swing, grid: TRACKS.map((_, i) => row(rows[i] ?? "")), vol: TRACKS.map(() => 0.8), mute: TRACKS.map(() => false) });
export const PRESETS: Beat[] = [
  beat("House", 124, 0, "X...X...X...X...", "", "....X.......X...", "x.x.x.x.x.x.x.x.", "..x...x...x...x.", "", "..x..x..x..x..x.", ""),
  beat("Boom bap", 90, 0.32, "X......x..X.....", "....X.......X...", "", "x.x.x.x.x.x.x.x.", "..............x.", "", "X.....x...x.....", ""),
  beat("Trap", 142, 0, "X.....x...X.....", "........X.......", "........x.......", "x.x.xxx.x.x.xxxx", "", "", "X.....x...X.....", "x.......x......."),
  beat("Rock", 116, 0, "X.......X.x.....", "....X.......X...", "", "x.x.x.x.x.x.x.x.", "", "..............xx", "X...x...X...x...", ""),
  beat("Bossa", 132, 0, "X..xX..xX..xX..x", "", "x..x..x...x..x..", "xxxxxxxxxxxxxxxx", "", "", "X..xX..xX..xX..x", ""),
];
export const EMPTY = beat("New beat", 110, 0);

/** Seconds from the start of the bar to a step. Swing pushes every second sixteenth late. */
export function stepTime(i: number, bpm: number, swing: number): number {
  const s = 60 / bpm / 4;
  return i * s + (i % 2 ? swing * s * 0.66 : 0);
}
export const barLength = (bpm: number) => (60 / bpm) * 4;

/** Anything saved or imported, made safe, or null if it is not a beat at all. */
export function readBeat(x: unknown): Beat | null {
  const b = x as Partial<Beat> | null;
  if (!b || typeof b !== "object" || !Array.isArray(b.grid)) return null;
  const clamp = (v: unknown, lo: number, hi: number, or: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or);
  return {
    name: typeof b.name === "string" ? b.name.slice(0, 60) : "Beat", bpm: clamp(b.bpm, 50, 220, 110), swing: clamp(b.swing, 0, 1, 0),
    grid: TRACKS.map((_, t) => Array.from({ length: STEPS }, (_, i) => clamp(Math.round(Number(b.grid![t]?.[i])), 0, 2, 0))),
    vol: TRACKS.map((_, t) => clamp(b.vol?.[t], 0, 1, 0.8)), mute: TRACKS.map((_, t) => b.mute?.[t] === true),
  };
}

/** Beats as a file: the open one, or several together. */
export const beatFile = (beats: readonly Beat[]): string => JSON.stringify({ format: "web-aios-beats", version: 1, beats }, null, 1);
export const MAX_BEATS = 60;
/** The beats in a file: ours, a bare beat, or a list of them. Empty when there are none. */
export function readBeatFile(text: string): Beat[] {
  let x: unknown;
  try { x = JSON.parse(text); } catch { return []; }
  const list = Array.isArray(x) ? x : (x as { beats?: unknown } | null)?.beats ?? [x];
  return (Array.isArray(list) ? list : []).slice(0, MAX_BEATS).map(readBeat).filter((b): b is Beat => b !== null);
}
/** Saved beats go by name, so one that arrives with a taken name gets a number. `full` is how
 *  many did not fit. */
export function addBeats(saved: readonly Beat[], more: readonly Beat[]): { saved: Beat[]; added: Beat[]; full: number } {
  const out = [...saved], names = new Set(saved.map((b) => b.name)), added: Beat[] = [];
  for (const b of more) {
    // The same beat again, from importing one file twice, is not a second beat.
    if (out.some((s) => JSON.stringify(s) === JSON.stringify(b))) { added.push(b); continue; }
    if (out.length >= MAX_BEATS) continue;
    let name = b.name;
    for (let n = 2; names.has(name); n++) name = `${b.name.slice(0, 55)} ${n}`;
    names.add(name);
    const one = { ...b, name }; out.push(one); added.push(one);
  }
  return { saved: out, added, full: more.length - added.length };
}

/** A 16-bit stereo WAV file. */
export function wav(left: Float32Array, right: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const n = left.length, out = new Uint8Array(new ArrayBuffer(44 + n * 4)), v = new DataView(out.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  text(0, "RIFF"); v.setUint32(4, 36 + n * 4, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, n * 4, true);
  const put = (at: number, x: number) => { const c = Math.max(-1, Math.min(1, x)); v.setInt16(at, c < 0 ? c * 32768 : c * 32767, true); };
  for (let i = 0; i < n; i++) { put(44 + i * 4, left[i]); put(46 + i * 4, right[i]); }
  return out;
}
