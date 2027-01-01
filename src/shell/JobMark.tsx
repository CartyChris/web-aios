import type { Badge } from "@/lib/job-badges";

/** On an app's icon: how many things wait for the person, or a turning ring while it works. */
export function JobMark({ badge }: { badge?: Badge }) {
  if (!badge) return null;
  return badge.needs
    ? <span className="job-needs" aria-hidden>{badge.needs > 9 ? "9+" : badge.needs}</span>
    : badge.busy ? <span className="job-busy" aria-hidden /> : null;
}
