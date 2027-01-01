"use client";

/** Looks things up before an agent starts, in the places the person ticked (lib/gather.ts). It only
 *  reads. A place that cannot be read is named and the run goes on without it. */

import { useSettings } from "./settings";
import { useVFS } from "./vfs";
import { material, pagesIn, readLooks, searchWords, type Found, type Gathered, type Look } from "@/lib/gather";
import { newSweep, sweepText } from "@/lib/backup-secrets";

const EACH_PAGE = 9000;

async function web(goal: string): Promise<Found[]> {
  const { webRead, webSearch } = await import("./webtools");
  const words = searchWords(goal);
  if (!words) return [];
  const results = await webSearch(words), pages = pagesIn(results);
  const read = await Promise.all(pages.map(async (ref): Promise<Found | null> => {
    const text = await webRead(ref, { maxChars: EACH_PAGE, links: false }).catch(() => "");
    return text.length > 300 ? { look: "web", title: /^(?:Title: )?(.{3,120})$/m.exec(text)?.[1] ?? ref, ref, text } : null;
  }));
  const got = read.filter((x) => x !== null);
  // No page could be read, but the results themselves say something.
  return got.length || !pages.length ? got : [{ look: "web", title: `Search results for ${words}`, ref: "web search", text: results }];
}

async function files(goal: string): Promise<Found[]> {
  const { searchAll } = await import("./search");
  const hits = new Map<string, number>();
  // Any of the words, not all of them: a file about the subject rarely repeats the whole request.
  for (const w of searchWords(goal, 8).split(" ").filter((x) => x.length > 3)) {
    for (const h of (await searchAll(w, { kinds: ["file", "note"], limit: 12 })).hits) hits.set(h.doc.id, (hits.get(h.doc.id) ?? 0) + 1);
  }
  const nodes = useVFS.getState().nodes, best = [...hits].sort((a, b) => b[1] - a[1]).slice(0, 4);
  return best.flatMap(([id]) => {
    const n = nodes[id.replace(/^file:/, "")];
    return n?.kind === "file" && !n.path.startsWith("/dsh/") && !n.path.startsWith("/.trash") && n.content.trim() ? [{ look: "files" as const, title: n.name, ref: n.path, text: n.content }] : [];
  });
}

async function memories(goal: string): Promise<Found[]> {
  const [{ useVault }, { relevant }] = await Promise.all([import("./vault"), import("@/lib/recall")]);
  const list = relevant(useVault.getState().memories, goal, Date.now(), 2500);
  return list.length ? [{ look: "memories", title: "What this person keeps in Memory Vault", ref: "Memory Vault", text: list.map((m) => `- ${m.text}`).join("\n") }] : [];
}

const WHERE: Record<Look, { run: (goal: string) => Promise<Found[]>; miss: string }> = {
  web: { run: web, miss: "The web could not be searched." }, files: { run: files, miss: "Your files could not be searched." }, memories: { run: memories, miss: "Memory Vault could not be read." },
};

export async function gather(goal: string, looks: readonly Look[], signal?: AbortSignal): Promise<Gathered> {
  const missed: string[] = [], all: Found[] = [];
  const parts = await Promise.all(readLooks(looks).map((l) => WHERE[l].run(goal).catch(() => { missed.push(WHERE[l].miss); return [] as Found[]; })));
  signal?.throwIfAborted();
  const keys = Object.values(useSettings.getState().ai.keys ?? {}).filter((k): k is string => typeof k === "string"), sweep = newSweep(keys);
  // A key that turns up in a file must not go to a model.
  for (const f of parts.flat()) all.push({ ...f, text: sweepText(f.text, sweep) });
  return { text: material(all), found: all.map(({ look, title, ref }) => ({ look, title, ref })), missed };
}
