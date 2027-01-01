"use client";

import { useMemo, useRef, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { bus } from "@/kernel/bus";
import { Icon } from "@/shell/icons";
import { cn } from "@/lib/cn";
import { DOMAINS, RESOURCES, searchResources, type Resource, type ResourceDomain } from "@/lib/resources";
import { Empty } from "./_ui";
import { useSize } from "./_games";

/* Resources: the best free places to learn, build and look things up, by domain
   (lib/resources.ts holds the list and the rules for what gets in). Each opens in
   the Browser, or goes to AIOS Chat with a question about it. */

export default function Resources({}: AppProps) {
  const [q, setQ] = useState("");
  const [domain, setDomain] = useState<ResourceDomain | "all">("all");
  const list = useMemo(() => searchResources(q, domain), [q, domain]);
  const counts = useMemo(() => Object.fromEntries(DOMAINS.map((d) => [d.id, RESOURCES.filter((r) => r.domain === d.id).length])), []);

  // In a narrow window, as on a phone, the domains are a scrolling row above the list.
  const root = useRef<HTMLDivElement>(null), narrow = useSize(root).w < 620;
  const open = (r: Resource) => bus.emit("app:open", { appId: "browser", args: { url: r.url } });
  const ask = (r: Resource) => bus.emit("aios-chat:ask", { prompt: `How can I get the most out of ${r.name} (${r.url})? Give me three concrete things to try first.`, context: { label: r.name, text: `${r.name}: ${r.blurb} ${r.url}` } });

  return (
    <div ref={root} className={cn("flex h-full min-h-0", narrow && "flex-col")} data-resources>
      <nav className={cn("shrink-0 p-1.5", narrow ? "flex gap-1 overflow-x-auto border-b border-[var(--border)]" : "w-48 overflow-y-auto border-r border-[var(--border)]")} aria-label="Domains">
        {[{ id: "all" as const, name: "Everything", icon: "grid" }, ...DOMAINS].map((d) => (
          <button
            key={d.id}
            onClick={() => setDomain(d.id)}
            aria-pressed={domain === d.id}
            className={cn("flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] hover:bg-[var(--hover)]", narrow ? "shrink-0 whitespace-nowrap" : "w-full", domain === d.id && "bg-[var(--hover)] font-medium")}
          >
            <Icon name={d.icon} size={14} />
            <span className="flex-1 truncate">{d.name}</span>
            <span className="text-[10.5px] text-[var(--muted)]">{d.id === "all" ? RESOURCES.length : counts[d.id]}</span>
          </button>
        ))}
      </nav>
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="shrink-0 border-b border-[var(--border)] p-2">
          <input className="os-input !py-1.5 text-[13px]" placeholder={`Search ${RESOURCES.length} free resources: "python docs", "maps", "datasets"...`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search resources" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
          {list.length === 0 ? (
            <Empty icon="search" title="Nothing matches" body="Try fewer words, or Everything." />
          ) : (
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(220px, 100%), 1fr))" }}>
              {list.map((r) => (
                <div key={r.id} className="os-card flex flex-col gap-1 !p-2.5" data-resource={r.id}>
                  <div className="flex items-center gap-1.5">
                    <Icon name={DOMAINS.find((d) => d.id === r.domain)?.icon ?? "link"} size={13} style={{ color: "var(--accent-ink)" }} />
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{r.name}</span>
                  </div>
                  <p className="flex-1 text-[11.5px] leading-snug text-[var(--muted)]">{r.blurb}</p>
                  <div className="truncate text-[10.5px] text-[var(--muted)]">{new URL(r.url).hostname.replace(/^www\./, "")}</div>
                  <div className="mt-1 flex gap-1">
                    <button className="os-btn flex-1 !py-1 text-[11px]" onClick={() => open(r)}><Icon name="browser" size={11} /> Open</button>
                    <button className="os-btn !py-1 text-[11px]" onClick={() => ask(r)} aria-label={`Ask AIOS Chat about ${r.name}`} title="Ask AIOS Chat how to use it"><Icon name="spark" size={11} /></button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
