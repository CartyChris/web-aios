"use client";

import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { bus } from "@/kernel/bus";
import { lazyPart } from "@/kernel/lazypart";
import { cn } from "@/lib/cn";
import { Icon } from "./icons";

/* AIOS Chat, as the shell sees it: a button, and a place for the panel. The agent, its tools and
   the panel are fetched when they are first needed (or when the browser is idle, lazy-parts.tsx),
   so none of it is part of what the first screen waits for. */

/** What the button shows. AiosChat.tsx keeps it up to date once it is there. */
export const useChatFace = create<{ open: boolean; busy: boolean }>()(() => ({ open: false, busy: false }));

/** Of a run that a reload cut off (RUN_KEY in AiosChat.tsx): it has to be offered. */
const wasCutOff = () => { try { return localStorage.getItem("webaios.aioschat.run.v1") !== null; } catch { return false; } };

const Panel = lazyPart<{ onReady: () => void }>(async () => {
  const [{ AiosChatPanel: Body }, { useAiosChat }] = await Promise.all([import("./AiosChatPanel"), import("./AiosChat")]);
  const show = () => { const { open, busy } = useAiosChat.getState(), f = useChatFace.getState(); if (f.open !== open || f.busy !== busy) useChatFace.setState({ open, busy }); };
  useAiosChat.subscribe(show);
  function Ready({ onReady }: { onReady: () => void }) {
    useEffect(onReady, [onReady]);
    return <Body />;
  }
  return { default: Ready };
});
export const preloadAiosChat = (): Promise<void> => Panel.preload();

/** The top bar's button with its panel. */
export function AiosChat() {
  return (
    <>
      <AiosChatButton />
      <AiosChatPanel />
    </>
  );
}

export function AiosChatButton() {
  const open = useChatFace((s) => s.open);
  const busy = useChatFace((s) => s.busy);
  return (
    <button
      onClick={() => bus.emit(open ? "aios-chat:close" : "aios-chat:open")}
      className={cn("os-btn !py-1", open && "!border-[var(--accent)]")}
      title="AIOS Chat: ask the selected model to operate the OS"
      aria-label="AIOS Chat"
      aria-expanded={open}
    >
      <Icon name="agents" size={13} /> <span className="ml-1 hidden md:inline">AIOS Chat</span>
      {busy && <span className="ml-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />}
    </button>
  );
}

/** Mount it exactly once. What other apps ask before the panel is there waits for it. */
export function AiosChatPanel() {
  const [wanted, setWanted] = useState(false);
  const waiting = useRef<Array<[string, unknown]>>([]);
  const ready = useRef(false);

  useEffect(() => {
    const later = (event: string) => (p: unknown) => {
      if (ready.current) return;
      waiting.current.push([event, p]);
      setWanted(true);
    };
    const offs = ["aios-chat:open", "aios-chat:ask"].map((e) => bus.on(e, later(e)));
    // After this screen is drawn: finding out must not hold it up.
    const t = setTimeout(() => { if (wasCutOff()) setWanted(true); }, 0);
    return () => { clearTimeout(t); offs.forEach((off) => off()); ready.current = false; };
  }, []);

  const [onReady] = useState(() => () => {
    // Runs after the panel's own listeners are in place: a child's effects come first.
    ready.current = true;
    for (const [e, p] of waiting.current.splice(0)) bus.emit(e, p);
  });

  return wanted ? <Panel onReady={onReady} /> : null;
}
