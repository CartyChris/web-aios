"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { toHtml, toDocx, toOdt, toMarkdown, fromMarkdown, fromDocx, fromOdt, wordCount, docText, type Doc } from "@/lib/office/doc";
import { parseDoc } from "@/lib/office/files";
import { WRITER_ACTIONS, TRANSLATE_TO, EDIT_SYSTEM, writerPrompt, cleanReply } from "@/lib/office/ai";
import { useOfficeFile, FileBar, AiPanel, roomForPanel, TB, useAiCall, pickFile, unzipPackage, downloadPackage, downloadBytes, printHtml, MIME } from "./common";
import { PageDialog } from "./PageDialog";
import { DEFAULT_PAGE, headerParts, pageSize } from "@/lib/office/page";
import { CommentsPanel } from "./CommentsPanel";
import { placedComments, type Comment } from "@/lib/office/comments";
import { domToDoc, htmlToDoc, markComment } from "./dom";
import { cn } from "@/lib/cn";

/* Writer: a word processor. The page is contentEditable; the document is the
   block model in lib/office/doc.ts, rebuilt from the page on every edit and
   stored as JSON in the OS filesystem. Real .docx and .odt go in and out;
   PDF is the browser's print-to-PDF. AI edits apply to the selection (or
   write at the caret) using the model chosen in Settings. */

const blank = (): Doc => ({ title: "Untitled", blocks: [{ t: "h", level: 1, runs: [{ text: "Untitled document" }] }, { t: "p", runs: [] }] });

const STYLES: Array<[string, string]> = [["p", "Body text"], ["h1", "Heading 1"], ["h2", "Heading 2"], ["h3", "Heading 3"], ["h4", "Heading 4"], ["blockquote", "Quote"], ["pre", "Code block"]];
const FONTS = ["Georgia, serif", "system-ui, sans-serif", "'Times New Roman', serif", "Inter, system-ui, sans-serif", "'Courier New', monospace"];
const COLORS = ["#111111", "#c0392b", "#d35400", "#b7950b", "#1e8449", "#1f618d", "#7d3c98", "#566573"];

let seq = 0;
const newCommentId = () => `n${Date.now().toString(36)}-${(++seq).toString(36)}`;

const exec = (cmd: string, value?: string) => document.execCommand(cmd, false, value);

export default function Writer({ args, win }: AppProps) {
  const f = useOfficeFile("writer", args, parseDoc, blank, win);
  const ai = useAiCall();
  const page = useRef<HTMLDivElement>(null);
  // Open by default where there is room; on a phone the document comes first.
  const [showAi, setShowAi] = useState(() => roomForPanel(win));
  const [showNav, setShowNav] = useState(false);
  const [showPage, setShowPage] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  /** The text a comment is being written about, in the document it is in. */
  const [draft, setDraft] = useState<null | { range: Range; quote: string; doc: number }>(null);
  const [activeNote, setActiveNote] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [font, setFont] = useState(FONTS[0]);
  const [paper, setPaper] = useState<"white" | "theme">("white");
  const [find, setFind] = useState<null | { q: string; r: string; n: number | null }>(null);
  const [block, setBlock] = useState("p");
  const [translateTo, setTranslateTo] = useState("Spanish");

  // Render the stored document into the page when a file opens -- and only
  // then: re-rendering on every keystroke, or when the first save gives the
  // document its path, would throw the caret away.
  const renderedFor = useRef<number | null>(null);
  useEffect(() => {
    if (!page.current || renderedFor.current === f.doc) return;
    renderedFor.current = f.doc;
    page.current.innerHTML = toHtml(f.data);
  }, [f.doc, f.data]);

  const sync = useCallback(() => {
    if (!page.current) return;
    const text = domToDoc(page.current, f.name);
    f.update((d) => ({ ...d, ...text }));
  }, [f]);

  const onInput = () => sync();

  const onPaste = (e: React.ClipboardEvent) => {
    const html = e.clipboardData.getData("text/html");
    if (!html) return; // plain text pastes as plain text by itself
    e.preventDefault();
    exec("insertHTML", toHtml(htmlToDoc(html)));
    sync();
  };

  // Keep the block-style menu in step with where the caret is.
  useEffect(() => {
    const onSel = () => {
      const s = document.getSelection();
      if (!s?.anchorNode || !page.current?.contains(s.anchorNode)) return;
      let n: Node | null = s.anchorNode;
      while (n && n !== page.current) {
        if (n.nodeType === 1) {
          const t = (n as HTMLElement).tagName.toLowerCase();
          if (["h1", "h2", "h3", "h4", "blockquote", "pre", "p"].includes(t)) { setBlock(t); return; }
        }
        n = n.parentNode;
      }
      setBlock("p");
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

  const cmd = (c: string, v?: string) => { page.current?.focus(); exec(c, v); sync(); };

  const insertTable = () => {
    const rows = 3, cols = 3;
    cmd("insertHTML", `<table>${Array.from({ length: rows }, (_, r) => `<tr>${Array.from({ length: cols }, () => (r ? "<td>&nbsp;</td>" : "<th>Header</th>")).join("")}</tr>`).join("")}</table><p><br></p>`);
  };
  const insertImage = async () => {
    const file = await pickFile("image/png,image/jpeg,image/gif,image/webp");
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) { ai.setError("Images are limited to 4 MB so the document stays quick to save."); return; }
    const url = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsDataURL(file); });
    cmd("insertImage", url);
  };
  const insertLink = () => {
    const url = window.prompt("Link address (https://...)");
    if (url && /^(https?:|mailto:)/i.test(url)) cmd("createLink", url);
  };

  /* ── AI ── */

  const selection = (): { range: Range; text: string } | null => {
    const s = document.getSelection();
    if (!s || !s.rangeCount || !page.current) return null;
    const range = s.getRangeAt(0);
    if (!page.current.contains(range.commonAncestorContainer)) return null;
    return { range, text: s.toString() };
  };

  const applyResult = (result: string, range: Range | null) => {
    const clean = cleanReply(result);
    page.current?.focus();
    const s = document.getSelection();
    if (range && s) { s.removeAllRanges(); s.addRange(range); }
    else if (s && page.current && !page.current.contains(s.anchorNode)) {
      const r = document.createRange();
      r.selectNodeContents(page.current);
      r.collapse(false);
      s.removeAllRanges();
      s.addRange(r);
    }
    // Structured replies (headings, lists) go in as blocks; plain text keeps the paragraph it lands in.
    if (/^(#{1,4}\s|[-*]\s|\d+\.\s|>\s)/m.test(clean) || clean.includes("\n\n")) exec("insertHTML", toHtml(fromMarkdown(clean)));
    else exec("insertText", clean);
    sync();
  };

  const runAction = async (instruction: string, needsSelection: boolean, name: string) => {
    const sel = selection();
    const text = sel?.text.trim() ? sel.text : "";
    if (needsSelection && !text) { ai.setError("Select some text first."); return; }
    const all = docText(f.data);
    const input = text || all.slice(-6000);
    const reply = await ai.run(EDIT_SYSTEM, writerPrompt(instruction, input, text ? all : ""), { name: `writer.${name}` });
    if (reply === null) return;
    if (!text && sel) sel.range.collapse(false);
    applyResult(reply, text ? sel!.range : sel?.range ?? null);
  };

  const freeForm = async (request: string) => {
    const sel = selection();
    const text = sel?.text.trim() ? sel.text : "";
    const prompt = text
      ? writerPrompt(request, text, docText(f.data))
      : `${request}\n\nWrite it as document text (Markdown for headings and lists). The document so far, for context:\n"""\n${docText(f.data).slice(-6000)}\n"""`;
    const reply = await ai.run(EDIT_SYSTEM, prompt, { name: "writer.ask" });
    if (reply !== null) applyResult(reply, sel?.range ?? null);
  };

  /* ── comments ── */

  // One side panel at a time: the document needs the room.
  const toggleAi = () => { setShowAi(!showAi); if (!showAi) setShowNotes(false); };
  const openNotes = (on: boolean) => { setShowNotes(on); setNoteError(null); if (on) setShowAi(false); else setDraft(null); };
  const startComment = () => {
    const sel = selection();
    openNotes(true);
    if (sel?.text.trim()) setDraft({ range: sel.range.cloneRange(), quote: sel.text.trim(), doc: f.doc });
    else setNoteError("Select the text to comment on first.");
  };
  const setNotes = (change: (list: Comment[]) => Comment[]) => f.update((d) => ({ ...d, comments: change(d.comments ?? []) }));
  const addComment = (text: string) => {
    if (!draft) return;
    const id = newCommentId();
    setDraft(null);
    if (!page.current?.contains(draft.range.commonAncestorContainer) || !markComment(draft.range, id)) {
      setNoteError("A comment cannot go there. Select some text outside a code block and try again.");
      return;
    }
    setNoteError(null);
    setActiveNote(id);
    setNotes((list) => [...list, { id, text, author: "Me", at: new Date().toISOString() }]);
    sync();
  };
  const spansOf = (id: string) => Array.from(page.current?.querySelectorAll<HTMLElement>(`[data-comment="${id}"]`) ?? []);
  const deleteComment = (id: string) => {
    for (const x of spansOf(id)) x.replaceWith(...Array.from(x.childNodes));
    setNotes((list) => list.filter((c) => c.id !== id));
    sync();
  };

  /* ── find and replace (text nodes only, so formatting survives) ── */

  const doFind = (replaceAll: boolean) => {
    if (!find?.q || !page.current) return;
    const walker = document.createTreeWalker(page.current, NodeFilter.SHOW_TEXT);
    let count = 0;
    const re = new RegExp(find.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.textContent ?? "";
      const m = t.match(re);
      if (!m) continue;
      count += m.length;
      if (replaceAll) n.textContent = t.replace(re, find.r);
    }
    setFind({ ...find, n: count });
    if (replaceAll) sync();
  };

  /* ── import / export ── */

  const importFile = async (kind: "docx" | "odt" | "md" | "html") => {
    const accept = { docx: ".docx", odt: ".odt", md: ".md,.markdown,.txt", html: ".html,.htm" }[kind];
    const file = await pickFile(accept);
    if (!file) return;
    const title = file.name.replace(/\.[^.]+$/, "");
    let doc: Doc;
    if (kind === "docx") doc = fromDocx(await unzipPackage(file), title);
    else if (kind === "odt") doc = fromOdt(await unzipPackage(file), title);
    else if (kind === "html") doc = htmlToDoc(await file.text(), title);
    else doc = fromMarkdown(await file.text(), title);
    f.createNew(parseDoc(doc), title);
  };

  const base = f.name.replace(/[^\w .-]/g, "_") || "document";
  const exportsMenu = [
    { id: "docx", label: "Word document (.docx)", run: () => downloadPackage(`${base}.docx`, toDocx({ ...f.data, title: f.name }, { when: new Date().toISOString() }), MIME.docx) },
    { id: "odt", label: "OpenDocument text (.odt)", run: () => downloadPackage(`${base}.odt`, toOdt({ ...f.data, title: f.name }, { when: new Date().toISOString() }), MIME.odt) },
    { id: "pdf", label: "PDF (print, then Save as PDF)", run: () => printHtml(toHtml({ ...f.data, title: f.name }, { standalone: true })) },
    { id: "html", label: "Web page (.html)", run: () => downloadBytes(`${base}.html`, toHtml({ ...f.data, title: f.name }, { standalone: true }), "text/html") },
    { id: "md", label: "Markdown (.md)", run: () => downloadBytes(`${base}.md`, toMarkdown(f.data), "text/markdown") },
    { id: "txt", label: "Plain text (.txt)", run: () => downloadBytes(`${base}.txt`, docText(f.data), "text/plain") },
  ];
  const importsMenu = [
    { id: "docx", label: "Word document (.docx)", run: () => importFile("docx") },
    { id: "odt", label: "OpenDocument text (.odt)", run: () => importFile("odt") },
    { id: "md", label: "Markdown or text", run: () => importFile("md") },
    { id: "html", label: "Web page (.html)", run: () => importFile("html") },
  ];

  const notes = useMemo(() => placedComments(f.data), [f.data]);
  // Comments are drawn by a stylesheet, so resolving one never touches the page being edited.
  const sheet = `[data-writer-sheet=${JSON.stringify(win.id)}]`;
  const noteCss = notes.filter((c) => !c.done).map((c) => `${sheet} [data-comment="${c.id}"]{background:color-mix(in srgb,var(--accent) ${activeNote === c.id ? 40 : 20}%,transparent);border-bottom:1px solid var(--accent)}`).join("");
  const stats = useMemo(() => wordCount(f.data), [f.data]);
  const headings = f.data.blocks.map((b, i) => ({ b, i })).filter((x) => x.b.t === "h") as Array<{ b: Extract<Doc["blocks"][number], { t: "h" }>; i: number }>;

  const jumpTo = (idx: number) => {
    const hs = page.current?.querySelectorAll("h1,h2,h3,h4");
    const k = headings.findIndex((h) => h.i === idx);
    hs?.[k]?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  // The sheet is the paper at 96 px to the inch. Its margins are a share of its width, so they
  // keep their proportion when the window is narrower than the paper. Its height belongs to the whole
  // sheet, and the text takes what a header and a footer leave.
  const setup = f.data.page ?? DEFAULT_PAGE;
  const [sheetW, sheetH] = pageSize(setup).map((n) => n * 96 * zoom);
  const share = (inches: number) => `${(inches / pageSize(setup)[0]) * 100}%`;
  const pageLine = (kind: "header" | "footer", margin: number) => setup[kind] && (
    <div className="h-0 shrink-0" style={kind === "header" ? { paddingTop: share(margin / 2) } : { paddingBottom: share(margin / 2) }} data-writer-line={kind}>
      <button className="relative block min-h-[28px] w-full -translate-y-1/2 truncate px-6 text-center opacity-70 hover:opacity-100" style={{ fontFamily: font, fontSize: `${12 * zoom}px` }} onClick={() => setShowPage(true)} aria-label={`Edit the ${kind}: ${setup[kind]}`} title={`Edit the ${kind}`}>
        {headerParts(setup[kind]).map((x) => ("field" in x ? "#" : x.text)).join("")}
      </button>
    </div>
  );

  return (
    <div className="relative flex h-full flex-col" data-office="writer">
      <FileBar
        icon="writer" name={f.name} savedAt={f.savedAt} onRename={f.rename} files={f.files} current={f.path}
        onOpen={f.open}
        onNew={() => { f.createNew(); }}
        imports={importsMenu} exports={exportsMenu}
        extra={<>
          <TB label="Navigator" icon="layout" active={showNav} onClick={() => setShowNav((v) => !v)} />
          <TB label="Comments" icon="chat" text={notes.length ? String(notes.length) : undefined} active={showNotes} onClick={() => openNotes(!showNotes)} />
          <TB label="AI assistant" icon="sparkles" active={showAi} onClick={toggleAi} />
        </>}
      />
      <div className="os-office-toolbar flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border)] px-2 py-1" role="toolbar" aria-label="Formatting">
        <TB label="Undo" text="Undo" onClick={() => cmd("undo")} />
        <TB label="Redo" text="Redo" onClick={() => cmd("redo")} />
        <select className="os-input !w-auto !py-0.5 text-[11.5px]" value={block} onChange={(e) => { setBlock(e.target.value); cmd("formatBlock", e.target.value); }} aria-label="Paragraph style">
          {STYLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select className="os-input !w-auto !py-0.5 text-[11.5px]" value={font} onChange={(e) => setFont(e.target.value)} aria-label="Page font">
          {FONTS.map((x) => <option key={x} value={x}>{x.split(",")[0].replace(/'/g, "")}</option>)}
        </select>
        <TB label="Bold" text="B" className="font-bold" onClick={() => cmd("bold")} />
        <TB label="Italic" text="I" className="italic" onClick={() => cmd("italic")} />
        <TB label="Underline" text="U" className="underline" onClick={() => cmd("underline")} />
        <TB label="Strikethrough" text="S" className="line-through" onClick={() => cmd("strikeThrough")} />
        <TB label="Inline code" text="</>" onClick={() => { const s = document.getSelection()?.toString(); if (s) cmd("insertHTML", `<code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code>`); }} />
        <span className="flex items-center gap-0.5" aria-label="Text colour">
          {COLORS.map((c) => <button key={c} className="h-4 w-4 rounded-sm border border-white/20" style={{ background: c }} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("foreColor", c)} aria-label={`Text colour ${c}`} title={c} />)}
        </span>
        <TB label="Align left" text="Left" onClick={() => cmd("justifyLeft")} />
        <TB label="Centre" text="Centre" onClick={() => cmd("justifyCenter")} />
        <TB label="Align right" text="Right" onClick={() => cmd("justifyRight")} />
        <TB label="Justify" text="Justify" onClick={() => cmd("justifyFull")} />
        <TB label="Bulleted list" text="List" onClick={() => cmd("insertUnorderedList")} />
        <TB label="Numbered list" text="1. List" onClick={() => cmd("insertOrderedList")} />
        <TB label="Indent" text="Indent" onClick={() => cmd("indent")} />
        <TB label="Outdent" text="Outdent" onClick={() => cmd("outdent")} />
        <TB label="Link" icon="link" onClick={insertLink} />
        <TB label="Insert table" text="Table" onClick={insertTable} />
        <TB label="Insert image" icon="image" onClick={() => void insertImage()} />
        <TB label="Horizontal rule" text="Rule" onClick={() => cmd("insertHorizontalRule")} />
        <TB label="Page break" text="Break" onClick={() => cmd("insertHTML", `<div style="page-break-after:always" data-pagebreak="1" class="os-pagebreak"></div><p><br></p>`)} />
        <TB label="Comment on the selected text" text="Comment" onClick={startComment} />
        <TB label="Page setup" text="Page" active={showPage} onClick={() => setShowPage(true)} />
        <TB label="Clear formatting" text="Clear" onClick={() => cmd("removeFormat")} />
        <TB label="Find and replace" icon="search" active={!!find} onClick={() => setFind(find ? null : { q: "", r: "", n: null })} />
        <select className="os-input !w-auto !py-0.5 text-[11.5px]" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Zoom">
          {[0.75, 0.9, 1, 1.15, 1.3, 1.5].map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}
        </select>
        <TB label={paper === "white" ? "Dark page" : "White page"} text={paper === "white" ? "Dark page" : "White page"} onClick={() => setPaper((p) => (p === "white" ? "theme" : "white"))} />
      </div>
      {find && (
        <form className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border)] px-2 py-1 text-[11.5px]" onSubmit={(e) => { e.preventDefault(); doFind(false); }}>
          <input className="os-input !w-40 !py-0.5" placeholder="Find" value={find.q} onChange={(e) => setFind({ ...find, q: e.target.value, n: null })} aria-label="Find" autoFocus />
          <input className="os-input !w-40 !py-0.5" placeholder="Replace with" value={find.r} onChange={(e) => setFind({ ...find, r: e.target.value })} aria-label="Replace with" />
          <button className="os-btn !py-0.5" type="submit">Count</button>
          <button className="os-btn !py-0.5" type="button" onClick={() => doFind(true)} disabled={!find.q}>Replace all</button>
          {find.n !== null && <span className="text-[var(--muted)]" aria-live="polite">{find.n} match{find.n === 1 ? "" : "es"}</span>}
        </form>
      )}
      <div className="app-split flex min-h-0 flex-1">
        {showNav && (
          <nav className="app-sidebar app-short w-44 shrink-0 overflow-y-auto border-r border-[var(--border)] p-2 text-[11.5px]" aria-label="Headings">
            <div className="os-label mb-1">Navigator</div>
            {headings.length ? headings.map(({ b, i }) => (
              <button key={i} className="block w-full truncate rounded px-1 py-0.5 text-left hover:bg-[var(--hover)]" style={{ paddingLeft: `${(b.level - 1) * 10 + 4}px` }} onClick={() => jumpTo(i)}>{b.runs.map((r) => r.text).join("") || "(empty heading)"}</button>
            )) : <div className="text-[var(--muted)]">No headings yet.</div>}
          </nav>
        )}
        <div className="min-h-0 flex-1 overflow-auto bg-black/20 p-3 @min-[621px]:p-6" onClick={(e) => { if (e.target === e.currentTarget) page.current?.focus(); }}>
          <div className={cn("mx-auto flex flex-col rounded-sm shadow-2xl", paper === "white" ? "bg-white text-[#1a1a1a]" : "bg-[var(--panel-solid)] text-[var(--text)]")} style={{ maxWidth: sheetW, minHeight: sheetH }} data-writer-sheet={win.id}>
            <style>{noteCss}</style>
            {pageLine("header", setup.margins.top)}
            <div
              ref={page}
              className="os-writer-page grow outline-none"
              style={{
                fontFamily: font, fontSize: `${16 * zoom}px`, lineHeight: 1.6,
                paddingTop: share(setup.margins.top / (setup.header ? 2 : 1)), paddingBottom: share(setup.margins.bottom / (setup.footer ? 2 : 1)),
                paddingLeft: share(setup.margins.left), paddingRight: share(setup.margins.right),
              }}
              contentEditable
              suppressContentEditableWarning
              spellCheck
              role="textbox"
              aria-multiline="true"
              aria-label={`Document: ${f.name}`}
              onInput={onInput}
              onPaste={onPaste}
              onClick={(e) => { const id = (e.target as Element).closest<HTMLElement>("[data-comment]")?.dataset.comment; if (id) setActiveNote(id); }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "b") { e.preventDefault(); cmd("bold"); }
                if ((e.metaKey || e.ctrlKey) && e.key === "i") { e.preventDefault(); cmd("italic"); }
                if ((e.metaKey || e.ctrlKey) && e.key === "u") { e.preventDefault(); cmd("underline"); }
                if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === "KeyM") { e.preventDefault(); startComment(); }
                if ((e.metaKey || e.ctrlKey) && e.key === "f") { e.preventDefault(); setFind({ q: document.getSelection()?.toString() ?? "", r: "", n: null }); }
              }}
            />
            {pageLine("footer", setup.margins.bottom)}
          </div>
        </div>
        {showNotes && (
          <CommentsPanel
            comments={notes} draft={draft?.doc === f.doc ? draft.quote : null} active={activeNote} error={noteError}
            onAdd={addComment} onCancel={() => setDraft(null)} onClose={() => openNotes(false)} onDelete={deleteComment}
            onJump={(id) => { setActiveNote(id); spansOf(id)[0]?.scrollIntoView({ block: "center", behavior: "smooth" }); }}
            onResolve={(id, done) => setNotes((list) => list.map((c) => (c.id === id ? { ...c, done } : c)))}
          />
        )}
        {showAi && (
          <AiPanel onClose={() => setShowAi(false)}
            title="Writing assistant"
            busy={ai.busy} error={ai.error} partial={ai.partial} provider={ai.provider} model={ai.model} onStop={ai.stop}
            placeholder="Ask for anything: draft a section, rewrite the selection..."
            onFree={(t) => void freeForm(t)}
            actions={[
              ...WRITER_ACTIONS.map((a) => ({ id: a.id, label: a.label, run: () => void runAction(a.instruction, a.needsSelection, a.id) })),
              { id: "translate", label: `Translate to ${translateTo}`, run: () => void runAction(`Translate this into ${translateTo}. Keep formatting.`, true, "translate") },
            ]}
          >
            <label className="text-[11px] text-[var(--muted)]">
              Translate to{" "}
              <select className="os-input !w-auto !py-0.5 text-[11px]" value={translateTo} onChange={(e) => setTranslateTo(e.target.value)}>
                {TRANSLATE_TO.map((l) => <option key={l}>{l}</option>)}
              </select>
            </label>
            <p className="text-[10.5px] leading-snug text-[var(--muted)]">Select text for the rewrite actions; with nothing selected, a request writes at the caret. Undo reverses any AI edit.</p>
          </AiPanel>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3 border-t border-[var(--border)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]" data-writer-status>
        <span>{stats.words} words</span>
        <span>{stats.chars} characters</span>
        <span>{f.data.blocks.filter((b) => b.t === "pagebreak").length + 1} section{f.data.blocks.some((b) => b.t === "pagebreak") ? "s" : ""}</span>
      </div>
      {showPage && <PageDialog page={setup} onApply={(next) => { f.update((d) => ({ ...d, page: next })); setShowPage(false); }} onClose={() => setShowPage(false)} />}
    </div>
  );
}
