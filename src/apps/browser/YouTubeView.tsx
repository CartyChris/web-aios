"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { Icon } from "@/shell/icons";
import { Spinner } from "../_ui";
import {
  STARTER_TOPICS, embedErrorMessage, embedUrl, lengthLabel, parseYoutubeUrl, readYtResult, searchUrlFor, thumbUrl, viewsLabel, watchUrl,
  youtubeUrlFor, type YtResult, type YtTarget, type YtVideo, type YtWatch,
} from "@/lib/youtube";

/** YouTube inside the Browser: a search box, a results grid, and a watch page that uses YouTube's
 *  official embedded player. A rewriting proxy cannot play YouTube, so this view is native: every
 *  step (a search, a video, a channel) is an ordinary entry in the tab's history, so Back, Forward,
 *  the address bar, bookmarks and tabs need no special cases. The data comes from /api/yt and is
 *  validated by readYtResult before anything is drawn. Pure rules live in src/lib/youtube.ts. */

const PLAYER_ORIGIN = "https://www.youtube-nocookie.com";
const btn = "os-btn min-h-[40px] !px-3 text-[12.5px]";

type Entry = YtResult | { error: string };

function apiFor(t: YtTarget): string | null {
  switch (t.kind) {
    case "search": return `/api/yt?kind=search&q=${encodeURIComponent(t.q)}`;
    case "watch": return `/api/yt?kind=watch&id=${t.id}`;
    case "channel": return `/api/yt?kind=channel&path=${encodeURIComponent(t.path)}`;
    case "playlist": return `/api/yt?kind=playlist&list=${t.list}`;
    default: return null;
  }
}

function titleOf(t: YtTarget | null, r: YtResult | null): string {
  if (!t) return "";
  if (t.kind === "home") return "YouTube";
  if (r?.kind === "watch") return r.watch.title;
  if (r?.kind === "search") return `${r.q} - YouTube`;
  if (r?.kind === "channel" || r?.kind === "playlist") return r.title ? `${r.title} - YouTube` : "";
  return "";
}

interface Props {
  tabId: string;
  url: string;
  /** Bumped by Reload, so a reload refetches while Back and Forward reuse what was already fetched. */
  nonce: number;
  hidden: boolean;
  onGo: (url: string) => void;
  onOpenNew: (url: string) => void;
  onTitle: (tabId: string, url: string, title: string) => void;
}

export function YouTubeView({ tabId, url, nonce, hidden, onGo, onOpenNew, onTitle }: Props) {
  const target = useMemo(() => parseYoutubeUrl(url), [url]);
  const key = `${url}|${nonce}`;
  const [cache, setCache] = useState<Record<string, Entry>>({});
  const inflight = useRef(new Set<string>());
  const entry = cache[key];

  useEffect(() => {
    const api = target ? apiFor(target) : null;
    if (!api || cache[key] !== undefined || inflight.current.has(key)) return;
    inflight.current.add(key);
    void (async () => {
      let next: Entry;
      try {
        const res = await fetch(api);
        const body: unknown = await res.json().catch(() => null);
        const parsed = res.ok ? readYtResult(body) : null;
        const said = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : "";
        next = parsed ?? { error: said || `YouTube did not answer (status ${res.status}).` };
      } catch (e) {
        next = { error: e instanceof Error ? e.message : "Could not reach YouTube." };
      }
      inflight.current.delete(key);
      setCache((c) => {
        const keys = Object.keys(c);
        const base = keys.length > 40 ? Object.fromEntries(keys.slice(-30).map((k) => [k, c[k]])) : c;
        return { ...base, [key]: next };
      });
    })();
  }, [target, key, cache]);

  const result = entry && !("error" in entry) ? entry : null;
  const error = entry && "error" in entry ? entry.error : null;
  const needsFetch = Boolean(target && apiFor(target));
  const loading = needsFetch && entry === undefined;
  const title = titleOf(target, result);
  useEffect(() => { if (title) onTitle(tabId, url, title); }, [title, tabId, url, onTitle]);

  const retry = useCallback(() => setCache((c) => { const { [key]: _gone, ...rest } = c; void _gone; return rest; }), [key]);
  const open = useCallback((e: React.MouseEvent, to: string) => {
    e.preventDefault();
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) onOpenNew(to);
    else onGo(to);
  }, [onGo, onOpenNew]);

  return (
    <div data-yt-view className={cn("absolute inset-0 overflow-y-auto @container", hidden && "invisible")} aria-hidden={hidden || undefined}>
      <div className="mx-auto w-full max-w-6xl p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] @md:p-4 @md:pb-[max(1rem,env(safe-area-inset-bottom))]">
        <SearchBox key={url} initial={target?.kind === "search" ? target.q : ""} onSearch={(q) => onGo(searchUrlFor(q))} />
        {target?.kind === "home" && <Home onGo={onGo} />}
        {loading && <div className="py-6"><Spinner label="Asking YouTube..." /></div>}
        {error && <Problem message={error} url={url} onRetry={retry} />}
        {result?.kind === "search" && <Results heading={`Results for \u201C${result.q}\u201D`} videos={result.videos} empty="No videos found. Try different words." open={open} />}
        {result?.kind === "playlist" && <Results heading={result.title || "Playlist"} videos={result.videos} empty="This playlist has no videos you can see here." open={open} />}
        {result?.kind === "channel" && (
          <div>
            <div className="mb-3 flex items-start gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {result.avatar && <img src={result.avatar} alt="" width={56} height={56} referrerPolicy="no-referrer" className="size-14 shrink-0 rounded-full bg-black/30" />}
              <div className="min-w-0">
                <h1 className="text-base font-medium">{result.title}</h1>
                {result.description && <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-[11.5px] text-[var(--muted)]">{result.description}</p>}
                <a href={youtubeUrlFor({ kind: "channel", path: result.path })} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-[40px] items-center gap-1 text-[11.5px] text-[var(--accent-ink)] underline">
                  <Icon name="external" size={11} /> Open channel on YouTube
                </a>
              </div>
            </div>
            <Results heading="Videos" videos={result.videos} empty="No videos found on this channel page." open={open} />
          </div>
        )}
        {result?.kind === "watch" && <WatchPage key={result.watch.id} data={result.watch} start={target?.kind === "watch" ? target.start : 0} open={open} />}
        {target?.kind === "watch" && !result && <WatchPage key={target.id} data={null} id={target.id} start={target.start} open={open} />}
      </div>
    </div>
  );
}

function SearchBox({ initial, onSearch }: { initial: string; onSearch: (q: string) => void }) {
  const [q, setQ] = useState(initial);
  return (
    <form role="search" className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim()) onSearch(q); }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search YouTube" aria-label="Search YouTube" className="os-input min-h-[40px] min-w-0 flex-1" style={{ fontSize: 16 }} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      <button type="submit" className={btn} data-variant="primary" disabled={!q.trim()}><Icon name="search" size={13} /> Search</button>
    </form>
  );
}

function Home({ onGo }: { onGo: (url: string) => void }) {
  return (
    <section data-yt-home>
      <div className="os-label mb-2">Start with a topic</div>
      <div className="flex flex-wrap gap-2">
        {STARTER_TOPICS.map((t) => <button key={t.label} className={btn} onClick={() => onGo(searchUrlFor(t.q))}>{t.label}</button>)}
      </div>
      <p className="mt-4 max-w-xl text-[11.5px] leading-relaxed text-[var(--muted)]">
        Videos play in YouTube&apos;s own player. Search, results and transcripts are fetched by this OS&apos;s server, so there is no
        sign-in and no personal feed. Paste any youtube.com or youtu.be link in the address bar to open it here.
      </p>
    </section>
  );
}

function Problem({ message, url, onRetry }: { message: string; url: string; onRetry: () => void }) {
  return (
    <div role="alert" data-yt-problem className="os-card space-y-2 text-[12px]">
      <div className="font-medium">YouTube would not answer</div>
      <p className="text-[var(--muted)]">{message}</p>
      <div className="flex flex-wrap gap-2">
        <button className={btn} onClick={onRetry}><Icon name="refresh" size={12} /> Try again</button>
        <a className={cn(btn, "inline-flex items-center gap-1")} href={url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={12} /> Open on YouTube</a>
      </div>
    </div>
  );
}

const meta = (v: YtVideo) => [viewsLabel(v.views), v.published].filter(Boolean).join(" \u00B7 ");

function Results({ heading, videos, empty, open }: { heading: string; videos: YtVideo[]; empty: string; open: (e: React.MouseEvent, to: string) => void }) {
  return (
    <section>
      <h2 className="mb-2 text-[13px] font-medium">{heading}</h2>
      {videos.length === 0 ? <p className="text-[12px] text-[var(--muted)]">{empty}</p> : (
        <div data-yt-grid className="grid gap-x-3 gap-y-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 220px), 1fr))" }}>
          {videos.map((v) => <Card key={v.id} v={v} open={open} />)}
        </div>
      )}
    </section>
  );
}

function Thumb({ v, className }: { v: YtVideo; className?: string }) {
  return (
    <div className={cn("relative aspect-video overflow-hidden rounded-lg bg-black/30", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={thumbUrl(v.id)} alt="" width={320} height={180} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
      {v.length && <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 text-[10.5px] tabular-nums text-white">{v.length}</span>}
    </div>
  );
}

function Card({ v, open }: { v: YtVideo; open: (e: React.MouseEvent, to: string) => void }) {
  const to = watchUrl(v.id);
  return (
    <a href={to} data-yt-card onClick={(e) => open(e, to)} className="block min-w-0 rounded-lg outline-offset-2 hover:opacity-90">
      <Thumb v={v} />
      <div className="mt-1.5 line-clamp-2 text-[12.5px] font-medium leading-snug">{v.title}</div>
      <div className="truncate text-[11px] text-[var(--muted)]">{v.channel}</div>
      <div className="truncate text-[11px] text-[var(--muted)]">{meta(v)}</div>
    </a>
  );
}

function SmallCard({ v, open }: { v: YtVideo; open: (e: React.MouseEvent, to: string) => void }) {
  const to = watchUrl(v.id);
  return (
    <a href={to} data-yt-card onClick={(e) => open(e, to)} className="flex min-h-12 gap-2 rounded-lg p-1 hover:bg-white/6">
      <Thumb v={v} className="w-[132px] shrink-0 !rounded" />
      <div className="min-w-0">
        <div className="line-clamp-2 text-[12px] font-medium leading-snug">{v.title}</div>
        <div className="truncate text-[10.5px] text-[var(--muted)]">{v.channel}</div>
        <div className="truncate text-[10.5px] text-[var(--muted)]">{meta(v)}</div>
      </div>
    </a>
  );
}

function WatchPage({ data, id: idProp, start, open }: { data: YtWatch | null; id?: string; start: number; open: (e: React.MouseEvent, to: string) => void }) {
  const id = data?.id ?? idProp ?? "";
  const frame = useRef<HTMLIFrameElement>(null);
  const [origin] = useState(() => window.location.origin);
  const [playerError, setPlayerError] = useState(0);
  const [more, setMore] = useState(false);
  const [showCues, setShowCues] = useState(false);
  const ytUrl = watchUrl(id);

  // The player reports its own errors (101/150: the owner forbids embedding) once it is told we are listening.
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== frame.current?.contentWindow || ev.origin !== PLAYER_ORIGIN) return;
      let d: unknown = ev.data;
      if (typeof d === "string") { try { d = JSON.parse(d); } catch { return; } }
      const m = d as { event?: unknown; info?: unknown } | null;
      if (m && m.event === "onError" && typeof m.info === "number") setPlayerError(m.info);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);
  const tell = (msg: unknown) => frame.current?.contentWindow?.postMessage(JSON.stringify(msg), PLAYER_ORIGIN);
  const seek = (t: number) => { tell({ event: "command", func: "seekTo", args: [t, true] }); tell({ event: "command", func: "playVideo", args: [] }); };

  const blocked = data?.embeddable === false || playerError > 0;
  const why = playerError > 0 ? embedErrorMessage(playerError) : data?.embedMessage || "This video cannot play here.";

  return (
    <div data-yt-watch className="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0">
        {blocked ? (
          <div data-yt-noembed role="alert" className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-lg border border-[var(--border)] bg-black/30 p-4 text-center text-[12.5px]">
            <p className="max-w-md">{why}</p>
            <a className={cn(btn, "inline-flex items-center gap-1")} data-variant="primary" href={ytUrl} target="_blank" rel="noopener noreferrer"><Icon name="external" size={12} /> Open on YouTube</a>
          </div>
        ) : (
          <div data-yt-player className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
            <iframe
              ref={frame}
              src={embedUrl(id, { start, origin })}
              title={data?.title ? `YouTube player: ${data.title}` : "YouTube player"}
              className="absolute inset-0 h-full w-full border-0"
              allow="autoplay; fullscreen; encrypted-media; picture-in-picture; accelerometer; gyroscope"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox allow-forms"
              onLoad={() => tell({ event: "listening", id: 1, channel: "widget" })}
            />
          </div>
        )}
        {data ? (
          <div className="mt-3 space-y-2">
            <h1 className="text-[15px] font-medium leading-snug">{data.title}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--muted)]">
              {data.channelPath ? (
                <a href={youtubeUrlFor({ kind: "channel", path: data.channelPath })} onClick={(e) => open(e, youtubeUrlFor({ kind: "channel", path: data.channelPath }))} className="inline-flex min-h-[40px] items-center text-[var(--fg,inherit)] underline">{data.channel}</a>
              ) : <span>{data.channel}</span>}
              {data.views && <span>{viewsLabel(data.views)}</span>}
              {data.seconds > 0 && <span>{lengthLabel(data.seconds)}</span>}
              <a href={ytUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[40px] items-center gap-1 text-[var(--accent-ink)] underline"><Icon name="external" size={11} /> Open on YouTube</a>
            </div>
            {data.description && (
              <div className="os-card !p-2.5 text-[12px]">
                <p className={cn("whitespace-pre-wrap break-words", !more && "line-clamp-3")}>{data.description}</p>
                <button className="mt-1 inline-flex min-h-[40px] items-center text-[var(--accent-ink)] underline" onClick={() => setMore((m) => !m)}>{more ? "Show less" : "Show more"}</button>
              </div>
            )}
            <div className="os-card !p-2.5 text-[12px]">
              {data.cues.length ? (
                <>
                  <button className="inline-flex min-h-[40px] items-center gap-1 font-medium" aria-expanded={showCues} onClick={() => setShowCues((s) => !s)}>
                    Transcript ({data.cues.length.toLocaleString("en-US")} lines) <Icon name="chevronRight" size={11} className={cn("transition-transform", showCues && "rotate-90")} />
                  </button>
                  {showCues && (
                    <div data-yt-transcript className="mt-1 max-h-72 overflow-y-auto">
                      {data.cues.map((c, i) => (
                        <button key={i} className="flex min-h-8 w-full gap-2 rounded px-1 text-left hover:bg-white/6" onClick={() => seek(c.t)} aria-label={`Play from ${lengthLabel(c.t) || "0:00"}`}>
                          <span className="w-12 shrink-0 tabular-nums text-[var(--accent-ink)]">{lengthLabel(c.t) || "0:00"}</span>
                          <span className="min-w-0">{c.text}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : <p className="text-[var(--muted)]">Transcript not available: {data.transcriptWhy || "this video has no captions"}.</p>}
            </div>
          </div>
        ) : <div className="mt-3"><Spinner label="Loading the video details..." /></div>}
      </div>
      {data && data.related.length > 0 && (
        <aside aria-label="More videos" className="min-w-0">
          <h2 className="mb-1 text-[13px] font-medium">More videos</h2>
          <div className="space-y-1">{data.related.map((v) => <SmallCard key={v.id} v={v} open={open} />)}</div>
        </aside>
      )}
    </div>
  );
}
