/* The host bridge for whole apps that run in a sandboxed frame (Claude Drive, the ported
   games, anything saved in AI Studio).

   Such a frame has no origin of its own, so it cannot read this desktop's storage, which is
   where saved keys live. The price is that `localStorage` throws in it. This script, put
   first in the document, gives the app a localStorage that works, a small record store for
   files, and (only where the host allows it) the model the person already chose. Everything
   goes by message and the key never enters the frame.

   PURE. Text in, text out. The receiving side is kernel/frames.ts. */

import type { ChatMessage, ContentPart, ToolSpec } from "./ai-transport";

export const HOST_KEY = "__aiosHost";
/** What an app may keep in its localStorage: the same five megabytes browsers give. */
export const LS_LIMIT = 5_000_000;

const SHIM = String.raw`(function(){var C=__CFG__,n=0,wait={};
function call(op,a,on){var id=++n;var p=new Promise(function(res,rej){wait[id]=[res,rej,on];var m={};m[C.k]=C.t;m.id=id;m.op=op;m.a=a;parent.postMessage(m,C.o)});p.id=id;return p}
addEventListener("message",function(e){var m=e.data;if(e.source!==parent||!m||m[C.k]!==C.t)return;e.stopImmediatePropagation();var w=wait[m.id];if(!w)return;if(m.part){if(w[2])w[2](m.part);return}delete wait[m.id];if(m.err)w[1](Object.assign(new Error(m.err),{name:m.name||"Error"}));else w[0](m.ok)});
function store(data,save){var has=function(k){return Object.prototype.hasOwnProperty.call(data,k)},size=function(){var t=0;for(var k in data)t+=k.length+data[k].length;return t};
var api={getItem:function(k){k=String(k);return has(k)?data[k]:null},
setItem:function(k,v){k=String(k);v=String(v);if(size()-(has(k)?data[k].length:0)+k.length+v.length>C.max)throw new DOMException("This app's storage is full.","QuotaExceededError");data[k]=v;save("put",k,v)},
removeItem:function(k){k=String(k);if(has(k)){delete data[k];save("del",k)}},clear:function(){for(var k in data)delete data[k];save("clear")},key:function(i){var k=Object.keys(data)[i];return k===undefined?null:k}};
return new Proxy(data,{get:function(t,k){if(k==="length")return Object.keys(data).length;if(typeof k==="string"&&Object.prototype.hasOwnProperty.call(api,k))return api[k];return typeof k==="string"&&has(k)?data[k]:undefined},set:function(t,k,v){api.setItem(k,v);return true},deleteProperty:function(t,k){api.removeItem(k);return true}})}
var seed=Object.assign(Object.create(null),C.ls);
function def(name,v){try{Object.defineProperty(window,name,{configurable:true,value:v})}catch(e){}}
def("localStorage",store(seed,function(op,k,v){call("ls."+op,{k:k,v:v}).catch(function(e){console.error(e.message)})}));
def("sessionStorage",store(Object.create(null),function(){}));
function pack(v){if(!(v&&typeof v==="object"))return Promise.resolve(v);var out=Array.isArray(v)?v.slice():Object.assign({},v),jobs=[];Object.keys(out).forEach(function(k){if(out[k] instanceof Blob){var b=out[k];jobs.push(b.arrayBuffer().then(function(a){out[k]={__blob:a,type:b.type}}))}});return Promise.all(jobs).then(function(){return out})}
window.aiosHost={ai:C.ai,db:{all:function(s){return call("db.all",{s:s})},get:function(s,k){return call("db.get",{s:s,k:k})},put:function(s,k,v){return pack(v).then(function(p){return call("db.put",{s:s,k:k,v:p})})},del:function(s,k){return call("db.del",{s:s,k:k})},clear:function(s){return call("db.clear",{s:s})}},
ask:function(a,o){o=o||{};if(!C.ai)return Promise.reject(new Error("This app may not use a model."));var p=call("ask",a,o.onPart);if(o.signal)o.signal.addEventListener("abort",function(){call("stop",{id:p.id}).catch(function(){})},{once:true});return p}};})();`;

/** Put the bridge first in the document, before any of the app's own scripts. */
export function injectHost(html: string, cfg: { token: string; origin: string; ls: Record<string, string>; ai: boolean }): string {
  const json = JSON.stringify({ k: HOST_KEY, t: cfg.token, o: cfg.origin || "*", ls: cfg.ls, ai: cfg.ai, max: LS_LIMIT }).replace(/</g, "\\u003c");
  const tag = `<script>${SHIM.replace("__CFG__", () => json)}</script>`;
  const at = /<head[^>]*>/i.exec(html) ?? /<html[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
  return at ? html.slice(0, at.index + at[0].length) + tag + html.slice(at.index + at[0].length) : tag + html;
}

export interface HostCall { id: number; op: string; a: Record<string, unknown> }
/** A message only counts if it carries this run's token. WHERE it came from is the caller's check. */
export function readHostCall(data: unknown, token: string): HostCall | null {
  const d = data as Record<string, unknown> | null;
  if (!token || !d || typeof d !== "object" || d[HOST_KEY] !== token || typeof d.id !== "number" || typeof d.op !== "string") return null;
  return { id: d.id, op: d.op, a: d.a && typeof d.a === "object" ? (d.a as Record<string, unknown>) : {} };
}

/** A record as the frame sent it: files arrive as bytes and become files again here. */
export function unpackRecord(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const out: Record<string, unknown> = { ...(v as Record<string, unknown>) };
  for (const [k, x] of Object.entries(out)) {
    const b = x as { __blob?: unknown; type?: unknown } | null;
    if (b && typeof b === "object" && b.__blob instanceof ArrayBuffer) out[k] = new Blob([b.__blob], { type: typeof b.type === "string" ? b.type : "" });
  }
  return out;
}

type Wire = { role?: unknown; content?: unknown; tool_calls?: unknown; tool_call_id?: unknown; reasoning?: unknown };
const str = (x: unknown) => (typeof x === "string" ? x : "");
/** Chat messages in the common OpenAI shape, as the desktop's own transport wants them. */
export function readWire(x: unknown): { system?: string; messages: ChatMessage[] } {
  const names = new Map<string, string>(), messages: ChatMessage[] = [], system: string[] = [];
  for (const m of (Array.isArray(x) ? x : []) as Wire[]) {
    const parts = Array.isArray(m?.content) ? (m.content as Array<Record<string, unknown>>) : null;
    const content = parts ? parts.flatMap((p): ContentPart[] => {
      const url = str((p.image_url as { url?: unknown } | undefined)?.url);
      // Only pictures carried in the message: never an address this desktop would go and fetch.
      return p.type === "text" ? [{ type: "text", text: str(p.text) }] : p.type === "image_url" && url.startsWith("data:image/") ? [{ type: "image", dataUrl: url }] : [];
    }) : str(m?.content);
    if (m?.role === "system") { system.push(typeof content === "string" ? content : ""); continue; }
    if (m?.role === "tool") { const id = str(m.tool_call_id); messages.push({ role: "tool", content: typeof content === "string" ? content : "", toolCallId: id, toolName: names.get(id) ?? "tool" }); continue; }
    if (m?.role !== "user" && m?.role !== "assistant") continue;
    const calls = (Array.isArray(m.tool_calls) ? m.tool_calls : []).flatMap((c: { id?: unknown; signature?: unknown; function?: { name?: unknown; arguments?: unknown } }) => {
      const name = str(c?.function?.name), id = str(c?.id);
      if (!name) return [];
      names.set(id, name);
      return [{ id, name, args: str(c.function?.arguments) || "{}", ...(str(c.signature) ? { signature: str(c.signature) } : {}) }];
    });
    messages.push({ role: m.role, content, ...(calls.length ? { toolCalls: calls } : {}), ...(str(m.reasoning) ? { reasoning: str(m.reasoning) } : {}) });
  }
  return { ...(system.length ? { system: system.join("\n\n") } : {}), messages };
}
export function readTools(x: unknown): ToolSpec[] {
  return (Array.isArray(x) ? x : []).slice(0, 64).flatMap((t: { function?: Record<string, unknown> }) => {
    const f = t?.function, name = str(f?.name);
    return /^[\w-]{1,64}$/.test(name) ? [{ name, description: str(f?.description).slice(0, 4000), parameters: (f?.parameters && typeof f.parameters === "object" ? f.parameters : { type: "object", properties: {} }) as Record<string, unknown> }] : [];
  });
}
