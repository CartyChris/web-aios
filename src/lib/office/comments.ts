/* ────────────────────────────────────────────────────────────────────────────
   Comments on a Writer document.

   What a comment says lives in Doc.comments; where it sits is on the text: each
   run it covers carries its id. Deleting the text therefore takes the comment
   off the page, and undoing that brings it back, so a comment whose text is
   gone is hidden and not exported, and dropped only when the file is next
   opened.

   Word and LibreOffice instead mark where a comment starts and ends. commentMarks()
   works those two places out for both exporters.

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

import type { Doc, Run } from "./doc";
import { all, attr, child, escapeXml, kids, parseXml, textOf } from "./xml";

export interface Comment {
  id: string;
  text: string;
  author: string;
  /** ISO time, or "" when the file did not say. */
  at: string;
  /** Resolved. */
  done?: boolean;
}

export const COMMENT_ID = /^[\w-]{1,40}$/;
const DATE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/;
/** A time from a file. Word writes no zone or a wrong "Z"; both are read as they stand.
 *  LibreOffice writes year 0 for a comment without a time. */
const when = (s: string | undefined): string => { const m = DATE.exec(s ?? ""); return m && Number.isFinite(Date.parse(`${m[0]}Z`)) ? `${m[0]}Z` : ""; };

/** Stored or imported comments, checked. */
export function parseComments(v: unknown): Comment[] {
  const seen = new Set<string>();
  const out: Comment[] = [];
  for (const c of (Array.isArray(v) ? v : []).slice(0, 1000)) {
    if (typeof c !== "object" || c === null) continue;
    const { id, text, author, at, done } = c as Record<string, unknown>;
    if (typeof id !== "string" || !COMMENT_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, text: typeof text === "string" ? text.slice(0, 5000) : "", author: typeof author === "string" ? author.slice(0, 100) : "", at: typeof at === "string" ? when(at) : "", ...(done === true ? { done: true } : {}) });
  }
  return out;
}

/** Every run of a document in reading order. */
export function docRuns(doc: Doc): Run[] {
  return doc.blocks.flatMap((b) => (b.t === "h" || b.t === "p" || b.t === "quote" ? b.runs : b.t === "list" ? b.items.flatMap((it) => it.runs) : b.t === "table" ? b.rows.flat(2) : []));
}

/** The comments that still have text, in the order they appear, with that text. */
export function placedComments(doc: Doc): Array<Comment & { quote: string }> {
  if (!doc.comments?.length) return [];
  const quotes = new Map<string, string>();
  for (const r of docRuns(doc)) for (const id of r.cm ?? []) quotes.set(id, (quotes.get(id) ?? "") + r.text);
  const byId = new Map(doc.comments.map((c) => [c.id, c]));
  return [...quotes].flatMap(([id, quote]) => { const c = byId.get(id); return c ? [{ ...c, quote }] : []; });
}

/** Where each comment starts (before a run) and ends (after one), as positions in `list`. */
export function commentMarks(doc: Doc): { list: Comment[]; before: Map<Run, number[]>; after: Map<Run, number[]> } {
  const list: Comment[] = placedComments(doc);
  const at = new Map(list.map((c, i) => [c.id, i]));
  const before = new Map<Run, number[]>(), last = new Map<number, Run>(), after = new Map<Run, number[]>();
  for (const r of docRuns(doc)) for (const id of r.cm ?? []) {
    const i = at.get(id);
    if (i === undefined) continue;
    if (!last.has(i)) before.set(r, [...(before.get(r) ?? []), i]);
    last.set(i, r);
  }
  for (const [i, r] of last) after.set(r, [...(after.get(r) ?? []), i]);
  return { list, before, after };
}

/* ── .docx ───────────────────────────────────────────────────────────────── */

export const W14 = "http://schemas.microsoft.com/office/word/2010/wordml";
export const W15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const paraId = (i: number) => (0x10000000 + i).toString(16).toUpperCase();

/** comments.xml, and the part beside it that says which are resolved. */
export function docxCommentParts(list: Comment[], ns: string): Array<{ path: string; content: string; kind: "comments" | "commentsExtended" }> {
  const para = (t: string, id: string) => `<w:p${id && ` w14:paraId="${id}"`}><w:r><w:t xml:space="preserve">${escapeXml(t)}</w:t></w:r></w:p>`;
  const body = list.map((c, i) => {
    const lines = c.text.split("\n");
    return `<w:comment w:id="${i}" w:author="${escapeXml(c.author)}" w:initials="${escapeXml([...c.author].slice(0, 1).join(""))}"${c.at ? ` w:date="${escapeXml(when(c.at))}"` : ""}>${lines.map((t, k) => para(t, k === lines.length - 1 ? paraId(i) : "")).join("")}</w:comment>`;
  }).join("");
  const head = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
  const extra = `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w14="${W14}" xmlns:w15="${W15}" mc:Ignorable="w14 w15"`;
  return [
    { kind: "comments", path: "word/comments.xml", content: `${head}<w:comments ${ns} ${extra}>${body}</w:comments>` },
    { kind: "commentsExtended", path: "word/commentsExtended.xml", content: `${head}<w15:commentsEx ${extra}>${list.map((c, i) => `<w15:commentEx w15:paraId="${paraId(i)}" w15:done="${c.done ? 1 : 0}"/>`).join("")}</w15:commentsEx>` },
  ];
}

/** Comments by the id the document body uses for them. */
export function docxComments(xml: string, extended: string): Map<string, Comment> {
  const done = new Set(all(parseXml(extended), "commentEx").filter((e) => /^(1|true)$/.test(attr(e, "done") ?? "")).map((e) => attr(e, "paraId") ?? ""));
  return new Map(all(parseXml(xml), "comment").map((c) => {
    const paras = all(c, "p"), id = attr(c, "id") ?? "";
    return [id, {
      id: `c${id}`, text: paras.map((p) => all(p, "t").map(textOf).join("")).join("\n"), author: attr(c, "author") ?? "", at: when(attr(c, "date")),
      ...(paras.some((p) => done.has(attr(p, "paraId") ?? "")) ? { done: true } : {}),
    }];
  }));
}

/* ── .odt ────────────────────────────────────────────────────────────────── */

export function odtAnnotation(c: Comment, i: number): string {
  return `<office:annotation office:name="c${i}"${c.done ? ` loext:resolved="true"` : ""}><dc:creator>${escapeXml(c.author)}</dc:creator>${c.at ? `<dc:date>${escapeXml(when(c.at).slice(0, 19))}</dc:date>` : ""}${c.text.split("\n").map((t) => `<text:p>${escapeXml(t)}</text:p>`).join("")}</office:annotation>`;
}

/** An office:annotation element as a comment. */
export function odtComment(n: ReturnType<typeof parseXml>, id: string): Comment {
  const text = (name: string) => { const c = child(n, name); return c ? textOf(c) : ""; };
  const lines = kids(n).flatMap((c) => (/(^|:)p$/.test(c.name) ? [textOf(c)] : /(^|:)list$/.test(c.name) ? all(c, "p").map(textOf) : []));
  return { id, text: lines.join("\n"), author: text("creator"), at: when(text("date")), ...(attr(n, "resolved") === "true" ? { done: true } : {}) };
}
