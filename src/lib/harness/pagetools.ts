import type { JsonSchema, ToolDef, ToolResult } from "./types";
import { WEB_RESULT_CHARS, WEB_TOOL_SPECS, type WebToolSpec } from "../webtool-spec";

/* Any page, for the ReAct Harness. The free-service catalogue (harness/webtools.ts) answers fixed
   questions (Wikipedia, arXiv, weather); it cannot search the web or read a page the model found.
   These two are the same web_search and web_read every other agent has, built from the same spec
   (lib/webtool-spec.ts), so what they are called, what they take and what they say stay one
   thing. web_open is left out: it shows a page to a person, and a harness run has no person
   looking at a window.

   Like the catalogue they are deterministic:false (the open web changes between runs) and
   readOnly, and they are registered only when the run asks for live tools at all
   (webServices: [] stays web-free and replayable). The transport arrives as injected functions,
   so this module touches no network and runs in Node against stubs. */

export interface PageToolRunners {
  search: (query: string, site?: string) => Promise<string>;
  read: (url: string, opts: { maxChars?: number; links?: boolean }) => Promise<string>;
}

/** What a page contributes to a ReAct observation unless the model asks for more: the observation
 *  is carried in every later turn of the run, so it is smaller than AIOS Chat's WEB_RESULT_CHARS. */
export const REACT_READ_CHARS = 6000;
const TIMEOUT_MS = 30_000;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

const schemaOf = (t: WebToolSpec): JsonSchema => ({
  type: "object",
  properties: Object.fromEntries(Object.entries(t.props).map(([k, v]) => [k, { type: v.type, description: v.description }])),
  required: t.args.filter((a) => !a.endsWith("?")).map((a) => a),
});

export function pageTools(run: PageToolRunners): ToolDef[] {
  const spec = (name: string): WebToolSpec => {
    const t = WEB_TOOL_SPECS.find((x) => x.name === name);
    if (!t) throw new Error(`no spec for ${name}`);
    return t;
  };
  const base = (t: WebToolSpec, example: string, go: (a: Record<string, unknown>) => Promise<string> | string | null): ToolDef => ({
    name: t.name,
    title: t.name === "web_search" ? "Search the web" : "Read a web page",
    description: t.desc,
    inputSchema: schemaOf(t),
    deterministic: false,
    annotations: { readOnly: true, destructive: false, openWorld: true, requiresApproval: false },
    timeoutMs: TIMEOUT_MS,
    example,
    run: async (a, ctx): Promise<ToolResult> => {
      const t0 = ctx.now();
      const missing = t.args.filter((n) => !n.endsWith("?") && !text(a[n]));
      if (missing.length) {
        const msg = `${t.name} needs ${missing.join(" and ")}`;
        return { status: "invalid_args", observation: `${msg}. Call it again as ${example}`, error: msg, ms: 0 };
      }
      try {
        const out = await go(a);
        return { status: "ok", observation: String(out || `${t.name} returned nothing.`).slice(0, WEB_RESULT_CHARS), ms: ctx.now() - t0 };
      } catch (e) {
        const msg = e instanceof Error ? e.message : "failed";
        return { status: "error", observation: `${t.name} failed: ${msg}. This is a failure, not an empty result: the question was not answered.`, error: msg, ms: ctx.now() - t0 };
      }
    },
  });
  return [
    base(spec("web_search"), 'web_search[{"query":"sourdough starter recipe"}]', (a) => run.search(text(a.query), text(a.site) || undefined)),
    base(spec("web_read"), 'web_read[{"url":"https://en.wikipedia.org/wiki/Sourdough"}]', (a) => {
      const n = Math.floor(Number(a.maxChars));
      return run.read(text(a.url), { maxChars: Number.isFinite(n) && n > 0 ? Math.min(n, WEB_RESULT_CHARS) : REACT_READ_CHARS, links: !(a.links === false || a.links === "false") });
    }),
  ];
}
