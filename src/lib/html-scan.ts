/* Linear-time stand-ins for the regexes that walk a stranger's HTML. PURE: strings in, strings out.

   `<x[\s\S]*?</x>` and `<[^>]+>` rescan to the end of the input from every opener that has no
   closer, so a page of unclosed tags costs the square of its length: minutes of a function's CPU
   for a few hundred KB. These give the same matches, and give up on a closer only once. */

/** What s.replace(/<[^>]+>/g, sub) gives. A "<" with no ">" anywhere after it is left alone. */
export const dropTags = (s: string, sub: string): string => s.replace(/<[^>]+(>?)/g, (m, close: string) => (close ? sub : m));

export interface Span { open: RegExpExecArray; inner: string; start: number; end: number }

/** The matches of `open[\s\S]*?close`, left to right. `open` must be global and must not be able
 *  to fail after scanning far (write a trailing ">" as ">?"). `closeFor` names the global closer
 *  of one opener, or null to pass over it. A closer that is missing once is missing for every
 *  later opener, so it is not searched for again. */
export function* spans(s: string, open: RegExp, closeFor: (open: RegExpExecArray) => RegExp | null): Generator<Span> {
  const missing = new Set<string>();
  open.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = open.exec(s))) {
    const close = closeFor(m);
    if (!close || missing.has(close.source)) continue;
    close.lastIndex = open.lastIndex;
    const c = close.exec(s);
    if (!c) { missing.add(close.source); continue; }
    yield { open: m, inner: s.slice(open.lastIndex, c.index), start: m.index, end: close.lastIndex };
    open.lastIndex = close.lastIndex;
  }
}

/** Every `open[\s\S]*?close` replaced by `sub`. */
export function replaceSpans(s: string, open: RegExp, closeFor: (open: RegExpExecArray) => RegExp | null, sub: string): string {
  let out = "", at = 0;
  for (const span of spans(s, open, closeFor)) { out += s.slice(at, span.start) + sub; at = span.end; }
  return out + s.slice(at);
}

export function pageTitle(html: string): string {
  const first = spans(html, /<title[^>]*>?/gi, (m) => (m[0].endsWith(">") ? /<\/title>/gi : null)).next().value;
  return first ? first.inner : "";
}

/** Strip a page down to readable prose so an agent's context isn't 90% markup. */
export function htmlToProse(html: string): string {
  let s = html;
  for (const name of ["script", "style", "noscript"]) s = replaceSpans(s, new RegExp(`<${name}`, "gi"), () => new RegExp(`</${name}>`, "gi"), " ");
  s = replaceSpans(s, /<!--/g, () => /-->/g, " ");
  return dropTags(s.replace(/<\/(p|div|h[1-6]|li|tr|section|article|br)>/gi, "\n"), " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 200_000);
}
