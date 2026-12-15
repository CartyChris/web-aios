"use client";

import { useEffect, useRef, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { hostFrame, type FrameHost } from "@/kernel/frames";
import { ErrorNote, Spinner } from "./_ui";

/* One of Chris's own HTML apps as a window. The file in public/ported is fetched as text and
   run with no origin of its own (see lib/framed.ts for what it can and cannot reach). */

export function Ported({ id, title, ai = false }: { id: string; title: string; ai?: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [host, setHost] = useState<FrameHost | null>(null), [err, setErr] = useState<string | null>(null), [turn, setTurn] = useState(0);
  useEffect(() => {
    let gone = false;
    fetch(`/ported/${id}.html`).then(async (r) => { if (!r.ok) throw new Error(`${title} could not be loaded (${r.status}).`); return hostFrame(id, await r.text(), { ai }); })
      .then((h) => { if (!gone) { setErr(null); setHost(h); } }, (e: Error) => { if (!gone) setErr(e instanceof TypeError ? `${title} could not be loaded. Check the connection and try again.` : e.message); });
    return () => { gone = true; };
  }, [id, title, ai, turn]);
  useEffect(() => host?.attach(() => ref.current?.contentWindow ?? null), [host]);
  if (err) return <ErrorNote error={err} onDismiss={() => setTurn(turn + 1)} />;
  if (!host) return <div className="grid h-full place-items-center"><Spinner label={`Opening ${title}`} /></div>;
  return <iframe ref={ref} srcDoc={host.doc} title={title} className="h-full w-full border-0 bg-[#05070c]" sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock" allow="fullscreen; gamepad; autoplay; clipboard-write" />;
}

export const ClaudeDrive = (_: AppProps) => { void _; return <Ported id="drive" title="Claude Drive" ai />; };
export const CityShooter = (_: AppProps) => { void _; return <Ported id="city" title="City Shooter" />; };
export const NexusWorlds = (_: AppProps) => { void _; return <Ported id="nexus" title="Nexus Worlds" ai />; };
export const FrameForge = (_: AppProps) => { void _; return <Ported id="frameforge" title="FrameForge" />; };
