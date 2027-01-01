"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { followTabs } from "@/kernel/follow-tabs";
import { batchedStorage } from "@/kernel/storage";
import { useWM } from "@/kernel/wm";
import { useJobs } from "@/kernel/jobs";
import { parseUrlBatch } from "@/lib/run-resume";
import { useVFS, notifySaved } from "@/kernel/vfs";
import { ask } from "@/lib/useAI";
import { useViewport } from "@/lib/useViewport";
import { noteFileName } from "@/lib/notelinks";
import { uniquePath } from "@/lib/vfsops";
import {
  readMissions, missionsFromDraft, storedMissions, blankMission, isBlank, missionTitle, editMission, ensureMission, insertMission, copyOf,
  missionToOpen, nextSourceId, claimsFrom, missionNote, MAX_MISSIONS, MAX_SOURCES, STORED_SOURCE_CHARS,
  type Claim, type Mission, type MissionFields, type Source,
} from "@/lib/atlas-missions";
import type { AppProps } from "@/kernel/types";
import { uid, download, relTime } from "@/lib/format";
import { Markdown, CopyButton, ErrorNote, Tabs, Empty, Spinner } from "./_ui";
import { cn } from "@/lib/cn";
import { Icon } from "@/shell/icons";

/* ────────────────────────────────────────────────────────────────────────────
   Atlas — ported from Astro-Atlas-Research-Harness.

   The original's real contribution was refusing to let a model's prose float
   free of its sources: every claim carries a source id, confidence is derived
   from how many independent sources back it, and the export is a table you can
   audit rather than an essay you have to trust. That structure is preserved
   here; the fetching goes through the OS's SSRF-guarded proxy.
   ──────────────────────────────────────────────────────────────────────────── */

/** Domain heuristics for a first-pass trust label. Deliberately crude and
 *  labelled as a heuristic in the UI — the point is to make the user look, not
 *  to pretend the tool has judgement. */
function inferTrust(host: string): Source["trust"] {
  const h = host.toLowerCase();
  if (/\.(gov|mil|edu)$/.test(h) || /\.gov\./.test(h)) return "high";
  if (/(reuters|apnews|bbc|nature|science|arxiv|nih|who|worldbank|oecd|imf)\./.test(h)) return "high";
  if (/(wikipedia|britannica|stackexchange|stackoverflow|github)\./.test(h)) return "medium";
  if (/(medium|substack|blogspot|wordpress|reddit|quora|x|twitter|facebook)\./.test(h)) return "low";
  return "unknown";
}

const EXTRACT_PROMPT = `You extract claims from source documents.

Return ONLY a JSON array. Each element: {"text": "<one factual claim, one sentence>", "sources": ["<source id>", ...]}

Rules:
- A claim must be checkable. "The market is exciting" is not a claim; "Revenue grew 14% in 2025" is.
- Attribute every claim to the source ids that actually support it. Never attribute to a source that does not say it.
- If two sources contradict each other, emit BOTH claims with their own source ids. Do not silently pick one.
- Emit at most 25 claims. Prefer the load-bearing ones.
- Output nothing but the JSON array.`;

interface MissionStore { missions: Mission[] }

/** What the version with a single draft left under its own key. Only read: that version can still open it. */
function draftMissions(): Mission[] {
  if (typeof window === "undefined") return [];
  try { return missionsFromDraft(window.localStorage.getItem("webaios.atlas.v1")); } catch { return []; }
}

const useMissions = create<MissionStore>()(
  persist(
    () => ({ missions: draftMissions() }),
    {
      name: "webaios.atlas.missions.v1",
      storage: batchedStorage(),
      partialize: (s) => ({ missions: storedMissions((s as MissionStore).missions) }),
      merge: (raw, now) => (raw ? { missions: readMissions((raw as { missions?: unknown }).missions) } : (now as MissionStore)),
    },
  ),
);
followTabs(useMissions);

const allMissions = () => useMissions.getState().missions;
const setMissions = (missions: Mission[]) => { if (missions !== allMissions()) useMissions.setState({ missions }); };
const edit = (id: string, change: (m: Mission) => MissionFields) => setMissions(editMission(allMissions(), id, Date.now(), change));
/** A new mission enters the list with its first change. False: the list is full. */
function begin(id: string): boolean {
  setMissions(ensureMission(allMissions(), id, Date.now()));
  return allMissions().some((m) => m.id === id);
}
const FULL = `Atlas keeps ${MAX_MISSIONS} missions. Delete one on the Missions tab first.`;
const shownElsewhere = (winId: string) =>
  useWM.getState().windows.flatMap((w) => (w.appId === "atlas" && w.id !== winId && typeof w.args?.mission === "string" ? [w.args.mission] : []));

export default function Atlas({ args, win }: AppProps) {
  const vfs = useVFS();
  const { touch } = useViewport();
  const missions = useMissions((s) => s.missions);
  // Which mission a window shows is part of the window, so it comes back with it.
  const [firstId] = useState(() => missionToOpen(allMissions(), shownElsewhere(win.id)) ?? uid("mission"));
  const openId = typeof args?.mission === "string" && args.mission ? args.mission : firstId;
  const openMission = useCallback((id: string) => useWM.getState().setArgs(win.id, { mission: id }), [win.id]);
  useEffect(() => { if (args?.mission !== openId) openMission(openId); }, [args, openId, openMission]);
  const mission = useMemo(() => missions.find((m) => m.id === openId) ?? blankMission(openId, 0), [missions, openId]);
  const { question, sources, claims, brief } = mission;
  /** For work that ends after the person opened another mission here. */
  const openRef = useRef(openId);
  useEffect(() => { openRef.current = openId; }, [openId]);

  const [tab, setTab] = useState("mission");
  const [urlInput, setUrlInput] = useState("");
  const [batchInput, setBatchInput] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [deleted, setDeleted] = useState<{ mission: Mission; at: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const setQuestion = (text: string) => { if (begin(openId)) edit(openId, () => ({ question: text })); else setError(FULL); };

  const addSource = useCallback(
    async (raw: string, missionId: string): Promise<boolean> => {
      const url = raw.trim();
      if (!url) return false;
      if (!begin(missionId)) { setError(FULL); return false; }
      if ((allMissions().find((m) => m.id === missionId)?.sources.length ?? 0) >= MAX_SOURCES) { setError(`A mission holds ${MAX_SOURCES} sources. Remove one first.`); return false; }
      // The id is given when the page arrives, from what the mission holds then.
      const add = (s: Omit<Source, "id">) => edit(missionId, (m) => ({ sources: [...m.sources, { ...s, id: nextSourceId(m) }] }));
      setBusy(`Fetching ${url}…`);
      setError(null);
      try {
        const res = await fetch(`/api/proxy?url=${encodeURIComponent(url)}&mode=text`);
        const data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error ?? `${res.status}`);
        const host = new URL(data.url).hostname;
        add({ url: data.url, title: data.title || host, text: data.text ?? "", host, fetchedAt: Date.now(), trust: inferTrust(host), bytes: (data.text ?? "").length });
        setUrlInput("");
        return true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Fetch failed.";
        setError(`${url} — ${msg}`);
        add({ url, title: url, text: "", host: safeHost(url), fetchedAt: Date.now(), trust: "unknown", bytes: 0, error: msg });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  /** Fetch many sources as one live job with a real k/n progress bar. */
  const addBatch = useCallback(async () => {
    const urls = parseUrlBatch(batchInput, sources.map((s) => s.url));
    if (!urls.length) { setError("No new http(s) URLs found in that text."); return; }
    const jobs = useJobs.getState();
    const jobId = jobs.start({ title: `Atlas: fetching ${urls.length} sources`, detail: `0/${urls.length}`, kind: "task", progress: 0, target: { appId: "atlas" } });
    let failed = 0;
    const id = openId;
    for (const [i, u] of urls.entries()) {
      // Deleted while its sources were coming in: the next one would bring it back.
      if (i && !allMissions().some((m) => m.id === id)) { jobs.finish(jobId, "error", "The mission was deleted"); return; }
      jobs.update(jobId, { detail: `${i}/${urls.length} · ${u}` });
      if (!(await addSource(u, id))) failed++;
      jobs.update(jobId, { progress: (i + 1) / urls.length, detail: `${i + 1}/${urls.length}` });
    }
    setBatchInput("");
    jobs.finish(jobId, failed === urls.length ? "error" : "done", `${urls.length - failed} fetched, ${failed} failed`);
  }, [batchInput, sources, openId, addSource]);

  // Work still running goes on and lands in the mission it was started in.
  const show = useCallback((id: string) => { openMission(id); setError(null); setTab("mission"); }, [openMission]);
  const newMission = useCallback(() => show(uid("mission")), [show]);

  const duplicate = (m: Mission) => {
    const now = Date.now(), copy = copyOf(m, uid("mission"), now);
    const r = insertMission(allMissions(), copy, 0, copy.id);
    if (!r) { setError(FULL); return; }
    setMissions(r.missions);
    show(r.id);
  };
  const remove = (m: Mission) => {
    const list = allMissions(), at = list.findIndex((x) => x.id === m.id);
    if (at < 0) return;
    const rest = list.filter((x) => x.id !== m.id);
    setDeleted({ mission: list[at], at });
    setMissions(rest);
    if (m.id === openId) openMission(missionToOpen(rest, shownElsewhere(win.id)) ?? uid("mission"));
  };
  const undoDelete = () => {
    if (!deleted) return;
    const r = insertMission(allMissions(), deleted.mission, deleted.at, uid("mission"));
    if (!r) { setError(FULL); return; }
    setMissions(r.missions);
    setDeleted(null);
  };
  const saveName = () => {
    if (renaming) edit(renaming.id, () => ({ name: renaming.text.trim() }));
    setRenaming(null);
  };

  const extractClaims = useCallback(async () => {
    const id = openId;
    const usable = sources.filter((s) => s.text && !s.error);
    if (!usable.length) { setError("Add at least one source that fetched successfully."); return; }
    setBusy("Extracting claims…");
    setError(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const jobId = useJobs.getState().start({ title: "Atlas: extracting claims", detail: `${usable.length} sources`, kind: "ai", target: { appId: "atlas" } });
    let ok = false;
    try {
      // Each source is capped so a single long page cannot crowd out the rest
      // of the corpus in the context window.
      const budget = Math.max(1500, Math.floor(60_000 / usable.length));
      const corpus = usable
        .map((s) => `[${s.id}] ${s.title} (${s.host})\n${s.text.slice(0, budget)}`)
        .join("\n\n---\n\n");

      const res = await ask({
        messages: [{ role: "user", content: `Question under investigation: ${question || "(general survey)"}\n\nSources:\n\n${corpus}` }],
        system: EXTRACT_PROMPT,
        maxTokens: 3000,
        signal: ctrl.signal,
      });

      const parsed = parseJsonArray(res.text);
      if (!parsed) throw new Error("The model did not return parseable JSON. Try again or use a stronger model.");

      const made = claimsFrom(parsed, usable.map((s) => s.id), () => uid("c"));
      edit(id, () => ({ claims: made }));
      if (openRef.current === id) setTab("claims");
      ok = true;
      useJobs.getState().finish(jobId, "done", `${made.length} claims`);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError(e instanceof Error ? e.message : "Extraction failed.");
    } finally {
      setBusy(null);
      if (!ok) useJobs.getState().finish(jobId, "error", "Extraction did not finish");
    }
  }, [sources, question, openId]);

  const writeBrief = useCallback(async () => {
    if (!claims.length) { setError("Extract claims first."); return; }
    const id = openId;
    setBusy("Writing brief…");
    setError(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const jobId = useJobs.getState().start({ title: "Atlas: writing brief", detail: `${claims.length} claims`, kind: "ai", target: { appId: "atlas" } });
    let ok = false;
    try {
      const table = claims
        .map((c) => `- [${c.confidence}] ${c.text} ${c.sourceIds.length ? `(${c.sourceIds.join(", ")})` : "(no source)"}`)
        .join("\n");
      const sourceList = sources.map((s) => `${s.id} = ${s.title} — ${s.url} [trust: ${s.trust}]`).join("\n");
      const res = await ask({
        messages: [{ role: "user", content: `Question: ${question}\n\nExtracted claims:\n${table}\n\nSources:\n${sourceList}` }],
        system: `Write a research brief answering the question from ONLY the claims given.

Requirements:
- Cite every assertion with its source id in square brackets, e.g. [S1].
- Give contested claims their own paragraph and present both sides.
- End with a section "What this does not settle" listing the open questions.
- Do not introduce facts that are not in the claims. If the claims cannot answer the question, say so.`,
        maxTokens: 2500,
        signal: ctrl.signal,
        onDelta: (_d, full) => edit(id, () => ({ brief: full })),
      });
      edit(id, () => ({ brief: res.text }));
      if (openRef.current === id) setTab("brief");
      ok = true;
      useJobs.getState().finish(jobId, "done", `${res.text.length.toLocaleString()} characters`);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError(e instanceof Error ? e.message : "Brief failed.");
    } finally {
      setBusy(null);
      if (!ok) useJobs.getState().finish(jobId, "error", "The brief did not finish; what streamed is kept");
    }
  }, [claims, sources, question, openId]);

  const exportMd = useCallback(() => {
    const lines = [
      `# Atlas mission: ${missionTitle(mission)}`,
      ...(mission.name && question ? ["", question] : []),
      "", `> ${new Date().toISOString()}`, "",
      "## Brief", "", brief || "_(not generated)_", "",
      "## Claims", "",
      "| Confidence | Claim | Sources |", "| --- | --- | --- |",
      ...claims.map((c) => `| ${c.confidence} | ${c.text.replace(/\|/g, "\\|")} | ${c.sourceIds.join(", ") || "—"} |`),
      "", "## Sources", "",
      ...sources.map((s) => `- **${s.id}** [${s.trust}] ${s.title} — <${s.url}>${s.error ? ` _(failed: ${s.error})_` : ""}`),
    ];
    return lines.join("\n");
  }, [mission, question, brief, claims, sources]);

  const exportNote = () => {
    const path = uniquePath(new Set(Object.keys(vfs.nodes)), `/notes/${noteFileName(missionTitle(mission))}`);
    vfs.write(path, missionNote(mission, Date.now()), { appId: "atlas" });
    notifySaved({ title: "Mission saved as a note", body: path, target: { appId: "notes", args: { path } } });
  };

  const stats = useMemo(() => ({
    corroborated: claims.filter((c) => c.confidence === "corroborated").length,
    single: claims.filter((c) => c.confidence === "single-source").length,
    contested: claims.filter((c) => c.confidence === "contested").length,
    ok: sources.filter((s) => !s.error).length,
  }), [claims, sources]);

  return (
    <div className="flex h-full flex-col">
      <Tabs
        tabs={[
          { id: "mission", label: "Mission", icon: "deepwork" },
          { id: "sources", label: `Sources (${sources.length})`, icon: "link" },
          { id: "claims", label: `Claims (${claims.length})`, icon: "claim" },
          { id: "brief", label: "Brief", icon: "report" },
          { id: "missions", label: `Missions (${missions.length})`, icon: "folder" },
        ]}
        active={tab}
        onChange={setTab}
      />

      <div className="shrink-0 border-b border-[var(--border)] px-2.5 py-1.5">
        <ErrorNote error={error} onDismiss={() => setError(null)} />
        {deleted && (
          <div className="mb-1.5 flex items-center gap-2 text-[12px]" role="status">
            <span className="min-w-0 flex-1 truncate">Deleted {missionTitle(deleted.mission)}</span>
            <button className="os-btn min-h-[28px] text-[11px]" onClick={undoDelete}>Undo</button>
            <button className="os-icon-btn" onClick={() => setDeleted(null)} aria-label="Dismiss"><Icon name="close" size={11} /></button>
          </div>
        )}
        <div className="mb-1 truncate text-[12px] font-medium" title={missionTitle(mission)}>{missionTitle(mission)}</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {busy ? (
            <>
              <Spinner label={busy} />
              <button className="os-btn !py-1 text-[11px]" onClick={() => abortRef.current?.abort()}>Cancel</button>
            </>
          ) : (
            <>
              <button className="os-btn !py-1 text-[11px]" onClick={extractClaims} disabled={!stats.ok}>Extract claims</button>
              <button className="os-btn !py-1 text-[11px]" onClick={writeBrief} disabled={!claims.length}>Write brief</button>
            </>
          )}
          <div className="flex-1" />
          {claims.length > 0 && (
            <>
              <span className="os-chip" title="Backed by 2+ independent sources"><Icon name="doubleCheck" size={11} /> {stats.corroborated}</span>
              <span className="os-chip" title="Only one source"><Icon name="half" size={11} /> {stats.single}</span>
              {stats.contested > 0 && <span className="os-chip !border-[var(--warn)] !bg-[var(--warn)]/15"><Icon name="warning" size={11} /> {stats.contested} contested</span>}
            </>
          )}
          {(claims.length > 0 || brief) && (
            <>
              <button className="os-btn !py-1 text-[11px]" onClick={() => { vfs.write(`/research/atlas-${Date.now()}.md`, exportMd(), { appId: "atlas" }); notifySaved({ title: "Mission saved to Files" }); }}>Save</button>
              <button className="os-btn !py-1 text-[11px]" onClick={() => download(`atlas-${Date.now()}.md`, exportMd(), "text/markdown")}>Export</button>
              <button className="os-btn !py-1 text-[11px]" onClick={exportNote} title="Save to Notes, with the sources numbered as they are cited">Export as note</button>
            </>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "mission" && (
          <div className="mx-auto max-w-2xl">
            <div className="os-label mb-1">Research question</div>
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={4000}
              aria-label="Research question"
              rows={3}
              placeholder="What are you trying to establish? Be specific — a vague question produces vague claims."
              className="os-input mb-3 resize-none"
            />
            <div className="os-label mb-1">Add a source URL</div>
            <div className="mb-3 flex gap-1.5">
              <input
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !busy && void addSource(urlInput, openId)}
                placeholder="https://…"
                aria-label="Source URL"
                className="os-input flex-1"
              />
              <button className="os-btn" onClick={() => void addSource(urlInput, openId)} disabled={!urlInput.trim() || !!busy}>Fetch</button>
            </div>
            <div className="os-label mb-1">Or paste several (one job, up to 25)</div>
            <div className="mb-3 flex flex-wrap gap-1.5">
              <textarea
                value={batchInput}
                onChange={(e) => setBatchInput(e.target.value)}
                rows={2}
                placeholder="https://… https://… (any separators)"
                aria-label="Several source URLs"
                className="os-input min-w-0 flex-1 resize-y text-[12px]"
              />
              <button className="os-btn" onClick={() => void addBatch()} disabled={!batchInput.trim() || !!busy}>
                Fetch {parseUrlBatch(batchInput, sources.map((s) => s.url)).length || ""}
              </button>
            </div>
            {!isBlank(mission) && (
              <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                <Icon name="save" size={11} /> Saved as you go, last change {relTime(mission.updatedAt)}. Up to {STORED_SOURCE_CHARS.toLocaleString()} characters are kept of each source, less for older missions when space is short.
                <button className="os-btn min-h-[28px] text-[11px]" onClick={newMission}>New mission</button>
              </div>
            )}
            <div className="os-card text-[12px] leading-relaxed text-[var(--muted)]">
              <div className="mb-1.5 font-medium text-[var(--text)]">How Atlas works</div>
              <ol className="list-decimal space-y-1 pl-4">
                <li>Fetch sources through the OS proxy, which strips markup and blocks private addresses.</li>
                <li>Extract checkable claims, each tagged with the source ids that support it.</li>
                <li>Confidence is derived, not asserted: two independent sources means corroborated, one means single-source, a direct contradiction means contested.</li>
                <li>The brief may only use extracted claims, and must cite each one.</li>
              </ol>
              <div className="mt-2">Trust labels are a domain heuristic, not a verdict. Check the source.</div>
            </div>
          </div>
        )}

        {tab === "sources" && (
          sources.length === 0 ? (
            <Empty icon="link" title="No sources yet" body="Add URLs on the Mission tab. Each one is fetched, stripped to readable text and given an id that claims cite." />
          ) : (
            <div className="space-y-2">
              {sources.map((s) => (
                <div key={s.id} className={cn("os-card", s.error && "!border-[var(--danger)]")}>
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="os-chip">{s.id}</span>
                    <TrustBadge trust={s.trust} />
                    <span className="min-w-0 flex-1 truncate font-medium text-[13px]">{s.title}</span>
                    <span className="text-[10px] text-[var(--muted)]">{relTime(s.fetchedAt)}</span>
                    <button className="os-btn !px-2 !py-0.5 text-[11px]" onClick={() => edit(openId, (m) => ({ sources: m.sources.filter((y) => y.id !== s.id) }))} aria-label={`Remove source ${s.id}`}><Icon name="close" size={11} /></button>
                  </div>
                  <a href={webUrl(s.url)} target="_blank" rel="noopener noreferrer" className="block truncate text-[11px] text-[var(--accent-ink)] underline">{s.url}</a>
                  {s.error ? (
                    <div className="mt-1 text-[11px] text-[var(--os-danger)]">Failed: {s.error}</div>
                  ) : (
                    <div className="mt-1 text-[11px] text-[var(--muted)]">{s.bytes.toLocaleString()} chars extracted{s.text.length < s.bytes ? `, first ${s.text.length.toLocaleString()} kept` : ""} · {s.text.slice(0, 180).replace(/\s+/g, " ")}…</div>
                  )}
                </div>
              ))}
            </div>
          )
        )}

        {tab === "missions" && (
          <div className="mx-auto max-w-2xl space-y-1.5">
            <button className="os-btn min-h-[40px]" data-variant="primary" onClick={newMission}><Icon name="plus" size={12} className="mr-1" />New mission</button>
            {missions.length === 0 && <Empty icon="folder" title="No missions yet" body="A mission is saved from its first word or source on." />}
            {[...missions].sort((a, b) => b.updatedAt - a.updatedAt).map((m) => (
              <div key={m.id} className={cn("os-card !p-2.5", m.id === openId && "!border-[var(--accent)]")}>
                {renaming?.id === m.id ? (
                  <form className="flex flex-wrap gap-1.5" onSubmit={(e) => { e.preventDefault(); saveName(); }}>
                    <input
                      className="os-input min-w-0 flex-1 !py-1 text-[12px]" style={{ fontSize: 16 }} aria-label="Mission name" maxLength={200} autoFocus={!touch}
                      value={renaming.text} placeholder="Empty: use the question"
                      onChange={(e) => setRenaming({ id: m.id, text: e.target.value })}
                      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setRenaming(null); } }}
                    />
                    <button className="os-btn min-h-[28px] text-[11px]" type="submit">Save name</button>
                    <button className="os-btn min-h-[28px] text-[11px]" type="button" onClick={() => setRenaming(null)}>Cancel</button>
                  </form>
                ) : (
                  <button className="block min-h-[28px] w-full text-left" onClick={() => show(m.id)} aria-current={m.id === openId || undefined}>
                    <span className="block break-words text-[12.5px] font-medium">{missionTitle(m)}</span>
                    <span className="block text-[10.5px] text-[var(--muted)]">
                      {m.id === openId ? "Open here · " : ""}{m.sources.length} source{m.sources.length === 1 ? "" : "s"}, {m.claims.length} claim{m.claims.length === 1 ? "" : "s"}{m.brief ? ", brief" : ""} · {relTime(m.updatedAt)}
                    </span>
                  </button>
                )}
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <button className="os-btn min-h-[28px] text-[11px]" onClick={() => setRenaming({ id: m.id, text: m.name })} aria-label={`Rename ${missionTitle(m)}`}>Rename</button>
                  <button className="os-btn min-h-[28px] text-[11px]" onClick={() => duplicate(m)} aria-label={`Duplicate ${missionTitle(m)}`}>Duplicate</button>
                  <button className="os-btn min-h-[28px] text-[11px]" onClick={() => remove(m)} aria-label={`Delete ${missionTitle(m)}`}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === "claims" && (
          claims.length === 0 ? (
            <Empty icon="claim" title="No claims extracted" body="Add sources, then press “Extract claims”. Each claim is tied to the source ids that back it." />
          ) : (
            <div className="space-y-1.5">
              {claims.map((c) => (
                <div key={c.id} className="os-card flex items-start gap-2.5 !py-2">
                  <ConfidenceBadge confidence={c.confidence} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] leading-relaxed">{c.text}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {c.sourceIds.length === 0 && <span className="text-[10px] text-[var(--os-danger)]">no supporting source</span>}
                      {c.sourceIds.map((sid) => {
                        const src = sources.find((s) => s.id === sid);
                        return (
                          <button
                            key={sid}
                            className="os-chip !text-[10px]"
                            title={src?.url}
                            onClick={() => { const u = src && webUrl(src.url); if (u) window.open(u, "_blank", "noopener"); }}
                          >
                            {sid} · {src?.host ?? "?"}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        )}

        {tab === "brief" && (
          brief ? (
            <div className="mx-auto max-w-3xl">
              <div className="mb-2 flex justify-end"><CopyButton text={brief} /></div>
              <Markdown text={brief} />
            </div>
          ) : (
            <Empty icon="report" title="No brief yet" body="Extract claims first, then press “Write brief”. The brief may only use extracted claims and must cite each one." />
          )
        )}
      </div>
    </div>
  );
}

function TrustBadge({ trust }: { trust: Source["trust"] }) {
  const map = { high: "var(--ok)", medium: "var(--accent)", low: "var(--warn)", unknown: "var(--muted)" };
  return (
    <span className="os-chip !text-[10px]" style={{ borderColor: map[trust], background: `color-mix(in srgb, ${map[trust]} 14%, transparent)` }} title="Domain heuristic, not a verdict">
      {trust}
    </span>
  );
}

function ConfidenceBadge({ confidence }: { confidence: Claim["confidence"] }) {
  const map: Record<Claim["confidence"], { glyph: string; color: string; title: string }> = {
    corroborated: { glyph: "doubleCheck", color: "var(--os-ok)", title: "Two or more independent sources" },
    "single-source": { glyph: "half", color: "var(--accent-ink)", title: "Exactly one source" },
    uncorroborated: { glyph: "circle", color: "var(--muted)", title: "No source attributed" },
    contested: { glyph: "warning", color: "var(--os-warn)", title: "Another claim contradicts this one" },
  };
  const c = map[confidence];
  return (
    <Icon name={c.glyph} size={13} className="mt-0.5 shrink-0" style={{ color: c.color }} label={c.title} />
  );
}

function safeHost(url: string): string {
  try { return new URL(url).hostname; } catch { return url.slice(0, 40); }
}

/** A failed source keeps what was typed, and storage can hold anything: only a web address becomes a link. */
const webUrl = (u: string): string | undefined => (/^https?:\/\//i.test(u) ? u : undefined);

/** Models wrap JSON in prose and fences no matter how firmly you ask them not
 *  to, so find the array rather than trusting the whole response. */
function parseJsonArray(text: string): Array<{ text?: unknown; sources?: unknown }> | null {
  const candidates = [text, text.replace(/^[\s\S]*?```(?:json)?\s*/i, "").replace(/```[\s\S]*$/, "")];
  const bracket = text.indexOf("[");
  const lastBracket = text.lastIndexOf("]");
  if (bracket !== -1 && lastBracket > bracket) candidates.push(text.slice(bracket, lastBracket + 1));
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c.trim());
      if (Array.isArray(parsed)) return parsed;
    } catch { /* try the next shape */ }
  }
  return null;
}
