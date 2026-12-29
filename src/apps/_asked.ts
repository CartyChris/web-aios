import { useCallback, useEffect, useState } from "react";
import { useWM } from "@/kernel/wm";
import type { AppProps } from "@/kernel/types";

/** Show what this window was asked to show: `show` runs with the text argument `key` (and `also`),
 *  when the window opens and each time it is asked again. The request is then taken off the window,
 *  because its arguments are saved: a reload must not go back to an old request, and the same thing
 *  can be asked for twice. */
export function useAsked({ win, args }: AppProps, show: (value: string, also: unknown) => void, key: string, also = "") {
  const value = args?.[key], extra = args?.[also], id = win.id;
  useEffect(() => {
    if (typeof value !== "string" || !value) return;
    useWM.getState().setArgs(id, { [key]: undefined, ...(also ? { [also]: undefined } : {}) });
    requestAnimationFrame(() => show(value, extra));
  }, [value, extra, id, key, also, show]);
}

/** Scroll one item in `root` into view and mark it for a moment. Items carry their id in `attr`. */
export function useReveal(root: React.RefObject<HTMLElement | null>, attr: string) {
  const [found, setFound] = useState<string | null>(null);
  const reveal = useCallback((id: string) => {
    setFound(id);
    // Two frames: what was just asked for has to be drawn first.
    requestAnimationFrame(() => requestAnimationFrame(() => root.current?.querySelector(`[${attr}="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" })));
    setTimeout(() => setFound((f) => (f === id ? null : f)), 1800);
  }, [root, attr]);
  return [found, reveal] as const;
}
