"use client";

/** The list of paid video jobs (rules in lib/media-jobs.ts), and running one without losing it. */
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { awaitMedia, checkMedia, getMediaModel, type MediaJob } from "@/lib/media";
import { forgetJob, jobDone, keepJob, readJobs, type VideoJob } from "@/lib/media-jobs";
import { followTabs } from "./follow-tabs";

interface JobState {
  jobs: VideoJob[];
  /** Jobs this page is waiting for or already shows. Not saved: a reload is when the list matters. */
  here: string[];
}

export const useMediaJobs = create<JobState>()(
  persist(
    (): JobState => ({ jobs: [], here: [] }),
    {
      // Written at once, not batched: the handle has to outlive a tab closed a moment later.
      name: "webaios.mediajobs.v1", storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ jobs: s.jobs }),
      merge: (raw, now) => ({ ...now, jobs: readJobs((raw as Partial<JobState> | undefined)?.jobs) }),
    },
  ),
);
followTabs(useMediaJobs);

/** Full storage throws after the state has changed. The job still runs, so that must not stop it. */
function change(p: (s: JobState) => Partial<JobState>) { try { useMediaJobs.setState(p); } catch { /* held in memory */ } }

export const forgetMediaJob = (id: string) => change((s) => ({ jobs: forgetJob(s.jobs, id), here: s.here.filter((x) => x !== id) }));

/** What an answer means for the list: arrived, failed for good, or still out there. */
function settle(id: string, r: MediaJob) {
  if (r.status === "done") change((s) => ({ jobs: jobDone(s.jobs, id, Date.now()) }));
  else if (r.status === "error" && !r.unasked) change((s) => ({ jobs: forgetJob(s.jobs, id) }));
  if (r.status !== "done") change((s) => ({ here: s.here.filter((x) => x !== id) }));
}

/** Use in place of awaitMedia: the same, with the handle written down before the first check. */
export async function finishMedia(modelId: string, first: MediaJob, { prompt, ...opts }: { prompt: string } & NonNullable<Parameters<typeof awaitMedia>[2]>): Promise<MediaJob> {
  const id = first.handle, model = getMediaModel(modelId);
  if (first.status !== "pending" || !id) return first;
  change((s) => ({ jobs: keepJob(s.jobs, { id, modelId, model: model?.name ?? modelId, provider: model?.provider ?? "", prompt, startedAt: Date.now() }), here: [...s.here, id] }));
  let result: MediaJob = { status: "error", unasked: true };
  try { return (result = await awaitMedia(modelId, first, opts)); } finally { settle(id, result); }
}

/** Ask about a kept job once. */
export async function checkMediaJob(job: VideoJob, apiKey?: string): Promise<MediaJob> {
  const r = await checkMedia(job.modelId, job.id, apiKey);
  if (r.status === "done") change((s) => ({ here: [...s.here, job.id] }));
  settle(job.id, r);
  return r;
}
