"use client";

import { useState } from "react";
import { useBridge } from "@/kernel/bridge";
import { useOperatorLink, supportsOperator } from "@/kernel/operator-link";
import { Icon } from "@/shell/icons";

/** "Agents may use this desktop": the one switch for agents outside the page, with how to
 *  connect the ones the Agent Console does not start itself. */
export function OperatorSwitch({ compact }: { compact?: boolean }) {
  const { on, connected, problem, setOn } = useOperatorLink();
  const base = useBridge((s) => s.base);
  const version = useBridge((s) => s.info?.version);
  const [copied, setCopied] = useState(false);
  const ready = version !== undefined && supportsOperator();
  // The token is written as a placeholder: a command on screen ends up in screenshots.
  const add = `claude mcp add --transport http web-aios ${base}/mcp --header "x-aurora-token: YOUR_TOKEN"`;
  return (
    <div className="text-[12px]" data-operator-switch data-connected={connected}>
      <label className="flex items-center gap-2 font-medium">
        <input type="checkbox" checked={on} disabled={!ready} onChange={(e) => setOn(e.target.checked)} data-human-only />
        <span className="flex-1">Agents may use this desktop</span>
        {on && <span className="h-2 w-2 rounded-full" style={{ background: connected ? "var(--ok)" : "var(--warn)" }} title={connected ? "Listening" : "Connecting"} />}
      </label>
      {!ready && <p className="mt-1 text-[11px] text-[var(--os-warn)]">Needs bridge 2.1; yours is {version ?? "not answering"}. Download it again on the Bridge app&apos;s Daemon tab.</p>}
      {problem && <p className="mt-1 text-[11px] text-[var(--os-warn)]">{problem}</p>}
      {compact ? (
        on && <p className="mt-1 text-[10.5px] leading-snug text-[var(--muted)]">Claude Code and Codex started here from now on can see and operate it. They ask first.</p>
      ) : (
        <>
          <p className="mt-1.5 leading-relaxed text-[var(--muted)]">
            Claude Code, Codex and other agents on your computer can open apps, click, type and arrange windows here. The first
            action asks you, you see a cursor, and Esc stops them. Deleting, sending and anything that reaches your computer
            asks each time, and they never see saved keys.
          </p>
          {on && (
            <div className="mt-2">
              <p className="mb-1">Started from the Agent Console, Claude Code and Codex are connected for you. Elsewhere, add it once per pairing, with the token the bridge printed:</p>
              <div className="flex items-start gap-1.5">
                <code className="min-w-0 flex-1 break-all rounded bg-[var(--os-wash-2)] p-2 text-[11px]">{add}</code>
                <button className="os-btn !py-1 text-[11px]" onClick={() => { void navigator.clipboard.writeText(add).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}><Icon name={copied ? "check" : "copy"} size={12} /> {copied ? "Copied" : "Copy"}</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
