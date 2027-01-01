"use client";

import { useSettings } from "@/kernel/settings";
import { LOOKS, readLooks, type Look } from "@/lib/gather";
import { cn } from "@/lib/cn";
import { Icon } from "@/shell/icons";

const NAMES: Record<Look, { label: string; icon: string; hint: string }> = {
  web: { label: "Web", icon: "browser", hint: "Searches for the words you wrote and reads the best three pages" },
  files: { label: "My files", icon: "files", hint: "Reads up to four of your files and notes about this. What they say goes to the model" },
  memories: { label: "Memories", icon: "vault", hint: "What you keep in Memory Vault about this. It goes to the model" },
};

/** Where an agent looks before it starts. One choice for every app that has it. */
export function LookFirst({ className }: { className?: string }) {
  const on = readLooks(useSettings((s) => s.ai.lookFirst)), setAI = useSettings((s) => s.setAI);
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5 text-[11.5px]", className)} role="group" aria-label="Look things up first">
      <span className="text-[var(--os-muted)]">Look up first</span>
      {LOOKS.map((l) => (
        <button key={l} type="button" aria-pressed={on.includes(l)} title={NAMES[l].hint} className={cn("os-btn !px-2 !py-0.5 text-[11.5px]", on.includes(l) && "!border-[var(--accent)] !bg-[var(--accent)]/16")} onClick={() => setAI("lookFirst", on.includes(l) ? on.filter((x) => x !== l) : [...on, l])}>
          <Icon name={NAMES[l].icon} size={11} />{NAMES[l].label}
        </button>
      ))}
    </div>
  );
}
