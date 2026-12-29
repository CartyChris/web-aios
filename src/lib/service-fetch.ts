"use client";

/* One way to fetch a catalogue service from the browser, so the Open Data app,
   the harness and desktop widgets cannot drift apart on how a failure reads. */

import type { ServiceDef } from "./services";

const parsed = (body: string): unknown => { try { return JSON.parse(body); } catch { return undefined; } };

/** What an error body says went wrong: `error` as text, or its `message` (openFDA's shape). */
function errorText(json: unknown): string {
  const e = (json as { error?: unknown } | null | undefined)?.error;
  const said = typeof e === "string" ? e : (e as { message?: unknown } | null | undefined)?.message;
  return typeof said === "string" ? said : "";
}

/** A host that sends CORS headers is called directly; everything else goes
 *  through the SSRF-guarded relay. A non-ok status throws so an error page is
 *  never handed to a parser, which would report it as an API shape change. The
 *  exception is a service whose way of saying "no matches" is a 404. */
export async function fetchServiceText(
  def: ServiceDef,
  args: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ body: string; url: string }> {
  const url = def.url(args);
  const direct = def.reach === "direct";
  const res = direct
    ? await fetch(url, { signal, headers: { accept: "application/json, text/plain, */*" } })
    : await fetch(`/api/proxy?mode=raw&url=${encodeURIComponent(url)}`, { signal });
  const body = await res.text();
  if (res.ok) return { body, url };
  const json = parsed(body);
  if (res.status === 404 && def.missIs404 && json !== undefined) return { body, url };
  throw new Error(direct ? `${def.provider} answered HTTP ${res.status}.` : errorText(json) || `HTTP ${res.status}`);
}
