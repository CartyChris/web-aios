"use client";

import { Component, useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { AppProps } from "./types";

/** Code-split apps that open at once.
 *
 *  next/dynamic is React.lazy under Suspense, and React holds every Suspense reveal back
 *  until 300 ms after the last one, to avoid flicker. Measured 2026-12-15: every app took
 *  300 to 360 ms on first open with its code already on disk. So this keeps the loaded
 *  module itself: an app that has been preloaded renders in the same commit that opens its
 *  window, and one that has not renders the moment its code arrives. */
export type LazyApp = ((props: AppProps) => ReactNode) & { preload: () => Promise<void> };

export function lazyApp(load: () => Promise<{ default: ComponentType<AppProps> }>, Loading: ComponentType): LazyApp {
  let Loaded: ComponentType<AppProps> | null = null;
  let pending: Promise<void> | null = null;
  const preload = () => (pending ??= load().then(
    (m) => { Loaded = m.default; },
    // A failed download must be retryable, not remembered.
    (e) => { pending = null; throw e; },
  ));
  function App(props: AppProps) {
    const [Body, setBody] = useState<ComponentType<AppProps> | null>(() => Loaded);
    const [failed, setFailed] = useState<Error | null>(null);
    useEffect(() => {
      if (Body) return;
      let on = true;
      preload().then(() => { if (on) setBody(() => Loaded); }, (e) => { if (on) setFailed(e instanceof Error ? e : new Error(String(e))); });
      return () => { on = false; };
    }, [Body]);
    if (failed) throw failed; // to the window's AppBoundary, which offers a retry
    return Body ? <Body {...props} /> : <Loading />;
  }
  return Object.assign(App, { preload });
}

/** One app throwing must cost one window, not the desktop. */
export class AppBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center" role="alert" data-app-crashed>
        <div className="text-[14px] font-medium">{this.props.name} stopped working</div>
        <p className="max-w-md break-words text-[12px] text-[var(--muted)]">{this.state.error.message || "Unknown error"}. The rest of the desktop is fine, and so are your files.</p>
        <button className="os-btn" data-variant="primary" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    );
  }
}
