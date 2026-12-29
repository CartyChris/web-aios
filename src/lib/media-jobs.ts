/* Video jobs that have been paid for. A provider bills when a job is submitted, and the only way
   back to the result is the handle it answered with, so that is written down before the first
   check and kept until the person forgets it. Never holds a key. PURE. */

export interface VideoJob {
  /** The provider's handle, which is also what tells two jobs apart. */
  id: string;
  modelId: string;
  /** For the screen: "Veo 3". */
  model: string;
  provider: string;
  prompt: string;
  startedAt: number;
  /** When the finished video arrived. The entry stays: the video itself is only in memory. */
  doneAt?: number;
}

export const MAX_JOBS = 20;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const time = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

export function readJob(raw: unknown): VideoJob | null {
  const j = (raw ?? {}) as Record<string, unknown>;
  // A handle cut short is worthless, so one that is too long to be real is refused instead.
  if (typeof j.id !== "string" || !j.id || j.id.length > 1000 || typeof j.modelId !== "string" || !j.modelId) return null;
  const doneAt = time(j.doneAt);
  return { id: j.id, modelId: j.modelId, model: text(j.model, 80) || j.modelId, provider: text(j.provider, 40), prompt: text(j.prompt, 500), startedAt: time(j.startedAt), ...(doneAt ? { doneAt } : {}) };
}

/** Newest first. Over the limit, jobs whose video has arrived go before any that has not. */
function trim(jobs: VideoJob[]): VideoJob[] {
  const out = jobs.slice();
  while (out.length > MAX_JOBS) { const at = out.map((j) => !!j.doneAt).lastIndexOf(true); out.splice(at < 0 ? out.length - 1 : at, 1); }
  return out;
}
export function readJobs(raw: unknown): VideoJob[] {
  const seen = new Set<string>();
  return trim((Array.isArray(raw) ? raw : []).map(readJob).filter((j): j is VideoJob => !!j && !seen.has(j.id) && !!seen.add(j.id)));
}
export const keepJob = (jobs: readonly VideoJob[], job: VideoJob): VideoJob[] => readJobs([job, ...jobs.filter((j) => j.id !== job.id)]);
export const forgetJob = (jobs: readonly VideoJob[], id: string): VideoJob[] => jobs.filter((j) => j.id !== id);
export const jobDone = (jobs: readonly VideoJob[], id: string, now: number): VideoJob[] => jobs.map((j) => (j.id === id ? { ...j, doneAt: now } : j));

function ago(ms: number): string {
  const m = Math.floor(ms / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  const [n, unit] = d ? [d, "day"] : h ? [h, "hour"] : [m, "minute"];
  return n < 1 ? "just now" : `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
export const jobLine = (j: VideoJob, now: number): string =>
  j.doneAt ? `A video you made ${ago(now - j.doneAt)} may still be available from ${j.model}.` : `A video you started ${ago(now - j.startedAt)} is still being made.`;
