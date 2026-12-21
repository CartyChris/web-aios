"use client";

import { Icon } from "@/shell/icons";
import { hostOf } from "@/lib/browser-tabs";
import type { Problem } from "@/lib/page-health";

/** Shown over a page that stayed blank, was blocked, or answered with an error: what happened, in
 *  plain words, and every way forward. Choosing the text version or the person's own computer is
 *  remembered for the site (both are free); cloud costs money, so it is offered and never remembered. */

const btn = "os-btn min-h-[40px] !px-3 text-[12.5px] inline-flex items-center justify-center gap-1";

interface Props {
  problem: Problem;
  url: string;
  bridgeOnline: boolean;
  hasCloudKey: boolean;
  onChoose: (view: "reader" | "computer" | "cloud") => void;
  onRetry: () => void;
  onDismiss: () => void;
}

export function ProblemPanel({ problem, url, bridgeOnline, hasCloudKey, onChoose, onRetry, onDismiss }: Props) {
  const host = hostOf(url) || "this site";
  return (
    <div data-page-problem={problem.kind} className="absolute inset-0 z-10 flex items-center justify-center overflow-y-auto bg-black/35 p-3" role="alertdialog" aria-label={problem.headline}>
      <div className="os-card w-full max-w-md space-y-3 text-[12.5px]" style={{ background: "var(--panel-solid, var(--window-bg, var(--bg)))" }}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium">{problem.headline}</div>
            <p className="mt-1 text-[var(--muted)]">{problem.detail}</p>
          </div>
          <button className="os-btn min-h-[40px] min-w-[40px] !px-2" onClick={onDismiss} aria-label="Hide this message and look at the page anyway" title="Hide this message"><Icon name="close" size={12} /></button>
        </div>
        <div className="grid gap-2 @container">
          <button className={btn} data-variant="primary" onClick={() => onChoose("reader")}><Icon name="file" size={12} /> Read the text</button>
          <a className={btn} href={url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={12} /> Open in a new browser tab</a>
          <button className={btn} onClick={() => onChoose("computer")} disabled={!bridgeOnline} title={bridgeOnline ? "Your computer fetches the page, with no proxy in between" : "Connect your computer in the Bridge app first"}>
            <Icon name="terminal" size={12} /> Use your own computer{!bridgeOnline && " (not connected)"}
          </button>
          <button className={btn} onClick={() => onChoose("cloud")} title="A remote browser that runs the page for real; it uses your Steel credits while it runs">
            <Icon name="browser" size={12} /> Use a cloud browser{hasCloudKey ? "" : " (needs a Steel key)"}
          </button>
          <button className={btn} onClick={onRetry}><Icon name="refresh" size={12} /> Try again</button>
        </div>
        <p className="text-[10.5px] text-[var(--muted)]">Reading the text or using your computer is remembered for {host}, so next time it starts there. No web page can promise that every site works here: some need a real browser with a real sign-in.</p>
      </div>
    </div>
  );
}
