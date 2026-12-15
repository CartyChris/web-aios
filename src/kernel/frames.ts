"use client";

/** The desktop's side of lib/framed.ts: one database, a drawer per framed app, and nothing a
 *  frame can say that reaches another app's drawer, because the drawer is chosen here. */

import { injectHost, readHostCall, readTools, readWire, unpackRecord, HOST_KEY } from "@/lib/framed";
import { operatorFrameScript } from "@/lib/operator-dom";
import { SECRET_SOURCE } from "@/lib/operator";
import { ask } from "@/lib/useAI";

/** Sandboxed apps are closed to the desktop, so the Operator's eyes and hands go in with them. */
const frameScript = operatorFrameScript(SECRET_SOURCE);
export const operable = (html: string) => { const at = html.search(/<\/body>(?![\s\S]*<\/body>)/i); return at < 0 ? html + frameScript : html.slice(0, at) + frameScript + html.slice(at); };

const LS = "ls";
let opening: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open("webaios-frames", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("rows");
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); opening = null; }; res(r.result); };
    r.onerror = () => rej(r.error ?? new Error("The browser would not open storage."));
  }).catch((e) => { opening = null; throw e; });
  return opening;
}
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const t = (await db()).transaction("rows", mode), q = fn(t.objectStore("rows"));
  return new Promise((res, rej) => { t.oncomplete = () => res(q.result); t.onerror = t.onabort = () => rej(t.error ?? new Error("The browser would not save that.")); });
}
// In IndexedDB's order an array comes after every string, so [] closes the range.
const drawer = (app: string, area?: string) => (area === undefined ? IDBKeyRange.bound([app], [app, []]) : IDBKeyRange.bound([app, area], [app, area, []]));

/** Everything an app kept, gone. For when the app itself is removed. */
export async function forgetFrame(app: string): Promise<void> { await run("readwrite", (s) => s.delete(drawer(app))); }

async function savedStrings(app: string): Promise<Record<string, string>> {
  const [keys, vals] = await Promise.all([run("readonly", (s) => s.getAllKeys(drawer(app, LS))), run("readonly", (s) => s.getAll(drawer(app, LS)))]);
  const out: Record<string, string> = {};
  keys.forEach((k, i) => { if (typeof vals[i] === "string") out[(k as string[])[2]] = vals[i] as string; });
  return out;
}

export interface FrameHost { doc: string; attach: (win: () => Window | null) => () => void }

/** Wrap a document so it runs with its own saved data. `ai` lets it use the chosen model. */
export async function hostFrame(app: string, html: string, opts: { ai?: boolean } = {}): Promise<FrameHost> {
  const token = crypto.randomUUID(), ls = await savedStrings(app).catch(() => ({}));
  const doc = injectHost(operable(html), { token, origin: location.origin, ls, ai: !!opts.ai });
  const attach = (win: () => Window | null) => {
    const asking = new Map<number, AbortController>();
    const onMsg = (e: MessageEvent) => {
      const from = win();
      if (!from || e.source !== from) return;
      const c = readHostCall(e.data, token);
      if (!c) return;
      const say = (m: object) => from.postMessage({ [HOST_KEY]: token, id: c.id, ...m }, "*"); // an opaque origin can only be reached as "*"
      void answer(app, c.op, c.a, c.id, !!opts.ai, asking, (part) => say({ part })).then((ok) => say({ ok }), (err: unknown) => { const x = err as Error; say({ err: x?.message || "That did not work.", name: x?.name }); });
    };
    window.addEventListener("message", onMsg);
    return () => { window.removeEventListener("message", onMsg); asking.forEach((a) => a.abort()); };
  };
  return { doc, attach };
}

async function answer(app: string, op: string, a: Record<string, unknown>, id: number, ai: boolean, asking: Map<number, AbortController>, part: (p: object) => void): Promise<unknown> {
  const area = `db:${String(a.s ?? "")}`, key = String(a.k ?? "");
  switch (op) {
    case "ls.put": await run("readwrite", (s) => s.put(String(a.v), [app, LS, key])); return true;
    case "ls.del": await run("readwrite", (s) => s.delete([app, LS, key])); return true;
    case "ls.clear": await run("readwrite", (s) => s.delete(drawer(app, LS))); return true;
    case "db.all": return run("readonly", (s) => s.getAll(drawer(app, area)));
    case "db.get": return run("readonly", (s) => s.get([app, area, key]));
    case "db.put": await run("readwrite", (s) => s.put(unpackRecord(a.v), [app, area, key])); return true;
    case "db.del": await run("readwrite", (s) => s.delete([app, area, key])); return true;
    case "db.clear": await run("readwrite", (s) => s.delete(drawer(app, area))); return true;
    case "stop": asking.get(Number(a.id))?.abort(); return true;
    case "ask": {
      if (!ai) throw new Error("This app may not use a model.");
      if (asking.size >= 4) throw new Error("Four questions are already running. Wait for one to finish.");
      const ctrl = new AbortController(), { system, messages } = readWire(a.messages), tools = readTools(a.tools), effort = a.effort;
      asking.set(id, ctrl);
      try {
        const r = await ask({
          messages, system, persona: false, signal: ctrl.signal, trace: { name: `${app} (framed app)` },
          ...(tools.length ? { tools } : {}), ...(typeof a.maxTokens === "number" ? { maxTokens: a.maxTokens } : {}),
          ...(effort === "low" || effort === "medium" || effort === "high" ? { reasoningEffort: effort } : {}),
          onDelta: (_d, full) => part({ text: full }), onReasoning: (_d, full) => part({ reasoning: full }),
        });
        return { text: r.text, reasoning: r.reasoning ?? "", finish: r.finish ?? "stop", toolCalls: r.toolCalls ?? [] };
      } finally { asking.delete(id); }
    }
    default: throw new Error(`Unknown request: ${op}`);
  }
}
