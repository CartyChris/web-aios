"use client";

import { useEffect, useState } from "react";
import { useSettings } from "@/kernel/settings";
import { checkMediaJob, forgetMediaJob, useMediaJobs } from "@/kernel/media-jobs";
import { jobLine, type VideoJob } from "@/lib/media-jobs";

/** Paid videos this page is not already waiting for: started before a reload, stopped, or not
 *  answered in time. Shows nothing when there are none. */
export function VideoJobs({ onVideo }: { onVideo: (job: VideoJob, dataUrl: string) => void }) {
  const jobs = useMediaJobs((s) => s.jobs), here = useMediaJobs((s) => s.here), keys = useSettings((s) => s.ai.keys);
  const [now, setNow] = useState(() => Date.now());
  const [asking, setAsking] = useState<string | null>(null);
  const [said, setSaid] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const list = jobs.filter((j) => !here.includes(j.id));
  const check = async (j: VideoJob) => {
    setAsking(j.id); setSaid(null);
    const r = await checkMediaJob(j, keys[j.provider]);
    setAsking(null); setNow(Date.now());
    if (r.status === "done" && r.dataUrl) onVideo(j, r.dataUrl);
    else setSaid({ id: j.id, text: r.status === "pending" ? "Not ready yet. Check again in a minute." : r.unasked ? `Could not check: ${r.error}` : `The video could not be made: ${r.error}` });
  };
  // A job that failed for good leaves the list, so its reason is shown on its own.
  const loose = said && !list.some((j) => j.id === said.id) ? said.text : null;
  if (!list.length && !loose) return null;
  return (
    <div className="mb-2 grid gap-1.5" role="group" aria-label="Videos you started">
      {loose && <p role="status" className="text-[11.5px]" style={{ color: "var(--os-warn)" }}>{loose}</p>}
      {list.map((j) => (
        <div key={j.id} className="os-card flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <div className="min-w-[160px] flex-1">
            <div>{jobLine(j, now)}</div>
            {j.prompt && <div className="truncate text-[11px] text-[var(--muted)]" title={j.prompt}>{j.model}: {j.prompt}</div>}
            {said?.id === j.id && <div role="status" className="text-[11px]" style={{ color: "var(--os-warn)" }}>{said.text}</div>}
          </div>
          <button className="os-btn min-h-[28px] !py-1 text-[11px]" data-variant="primary" disabled={asking !== null} onClick={() => void check(j)}>{asking === j.id ? "Checking" : j.doneAt ? "Get it again" : "Check now"}</button>
          <button className="os-btn min-h-[28px] !py-1 text-[11px]" disabled={asking === j.id} onClick={() => forgetMediaJob(j.id)} title="Takes it off this list. It does not stop or refund the job.">Forget</button>
        </div>
      ))}
    </div>
  );
}
