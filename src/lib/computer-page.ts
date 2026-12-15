/* ────────────────────────────────────────────────────────────────────────────
   Browser "Computer" mode: a page fetched by the person's own computer through
   the bridge, shown here.

   The HTML arrives as text, so it is rendered with srcdoc in a sandbox WITHOUT
   allow-same-origin: it can run its scripts and draw, but it has an opaque origin
   and can never read this OS's storage (where keys live). A <base> makes its
   relative links and images resolve against the real site, and a small shim turns
   link clicks and GET form submits into messages, so the next page is fetched
   through the computer too instead of the frame wandering off on its own.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

export const COMPUTER_NAV_KEY = "webaiosComputerNav";

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* Runs inside the page. Kept tiny and dependency-free; message only, never eval. */
const SHIM = `(function(){var K=${JSON.stringify(COMPUTER_NAV_KEY)};function go(u){try{var x=new URL(u,document.baseURI);if(x.protocol==="http:"||x.protocol==="https:"){var m={};m[K]=x.href;parent.postMessage(m,"*");return true}}catch(e){}return false}
document.addEventListener("click",function(e){if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey)return;var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(!a)return;var h=a.getAttribute("href")||"";if(h.charAt(0)==="#"||/^javascript:/i.test(h))return;if(go(a.href))e.preventDefault()},true);
document.addEventListener("submit",function(e){var f=e.target;if(!f||(f.method||"get").toLowerCase()!=="get")return;var u=new URL(f.action||document.baseURI,document.baseURI);new FormData(f).forEach(function(v,k){if(typeof v==="string")u.searchParams.append(k,v)});if(go(u.href))e.preventDefault()},true);})();`;

/** The srcdoc for a fetched page: <base> and the navigation shim first in <head>. */
export function computerSrcdoc(html: string, finalUrl: string): string {
  const head = `<base href="${escapeAttr(finalUrl)}"><meta name="referrer" content="no-referrer"><script>${SHIM}</script>`;
  const m = /<head(\s[^>]*)?>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + head + html.slice(m.index + m[0].length);
  const h = /<html(\s[^>]*)?>/i.exec(html);
  if (h) return html.slice(0, h.index + h[0].length) + `<head>${head}</head>` + html.slice(h.index + h[0].length);
  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
}

/** Non-HTML responses (JSON, text, feeds) are shown as text rather than parsed as a page. */
export function textSrcdoc(text: string, finalUrl: string): string {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html><html><head><base href="${escapeAttr(finalUrl)}"><style>body{margin:0;background:#0b1220;color:#e5e7eb;font:12px/1.5 ui-monospace,Menlo,monospace}pre{white-space:pre-wrap;word-break:break-word;padding:12px;margin:0}</style></head><body><pre>${esc}</pre></body></html>`;
}

/** Accepts a message only if it is a navigation request with an http(s) URL. */
export function readComputerNav(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const u = (data as Record<string, unknown>)[COMPUTER_NAV_KEY];
  if (typeof u !== "string" || u.length > 8192) return null;
  try {
    const x = new URL(u);
    return x.protocol === "http:" || x.protocol === "https:" ? x.href : null;
  } catch { return null; }
}
