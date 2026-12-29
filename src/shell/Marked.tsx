import { splitByMatches } from "@/lib/browser-tabs";
import type { Excerpt } from "@/lib/search-all";

/** Text with its matches marked. Text nodes only: what was saved never becomes markup. */
export function Marked({ of }: { of: Excerpt }) {
  return splitByMatches(of.text, of.spans).map((run, i) =>
    run.hit === null ? <span key={i}>{run.text}</span> : (
      <mark key={i} style={{ background: "color-mix(in srgb, var(--accent) 35%, transparent)", color: "inherit", borderRadius: 2 }}>{run.text}</mark>
    ),
  );
}
