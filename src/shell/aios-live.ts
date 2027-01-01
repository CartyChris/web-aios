"use client";

import { create } from "zustand";
import { partialFinal } from "@/lib/aios-agent";

/** The answer as it arrives. Not in the chat's own store, which saves itself on every change. */
export const useLiveAnswer = create<{ text: string }>()(() => ({ text: "" }));
const LIVE_MS = 60;
/** Shows an answer while it is written, at most every LIVE_MS. */
export function liveAnswer(): { delta: (d: string, full: string) => void; end: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined, latest = "";
  const show = () => { timer = undefined; useLiveAnswer.setState({ text: partialFinal(latest) }); };
  return {
    delta: (_d, full) => { latest = full; timer ??= setTimeout(show, LIVE_MS); },
    end: () => { clearTimeout(timer); timer = undefined; if (useLiveAnswer.getState().text) useLiveAnswer.setState({ text: "" }); },
  };
}
