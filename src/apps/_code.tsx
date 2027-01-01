"use client";

import { memo, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import { TOKEN_CLASS, MAX_HIGHLIGHT, languageForPath, tokenize } from "@/lib/highlight";
import { indent, newline, toggleComment, wrap, type Edit } from "@/lib/code-edit";
import { cn } from "@/lib/cn";

/* A text box for code: coloured, numbered, and still a plain <textarea>.

   The coloured copy lies under the box, laid out by the same rules, and the box's own letters are
   clear. So the caret, the selection, Undo, a phone's keyboard, screen readers and everything that
   reads or sets the box's value go on as they were. */

/** Past this many lines the copy is left out: every key would lay all of them out again. */
const MAX_LINES = 4000;

type Props = Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & {
  ref?: React.Ref<HTMLTextAreaElement>;
  value: string;
  /** The file's name or path: its ending says which language this is. */
  path: string;
  onText: (text: string, el: HTMLTextAreaElement) => void;
  /** The line the caret is on, from 1, to mark it. */
  line?: number;
};

type Bit = { c: string | null; t: string };
/** The tokens, line by line: a comment over three lines is three bits. */
function linesOf(src: string, lang: string | null): Bit[][] {
  const out: Bit[][] = [[]];
  for (const k of tokenize(src, lang)) {
    const c = k.kind && TOKEN_CLASS[k.kind];
    k.text.split("\n").forEach((t, i) => { if (i) out.push([]); if (t) out[out.length - 1].push({ c, t }); });
  }
  return out;
}

const Line = memo(function Line({ bits, now }: { bits: Bit[]; now: boolean }) {
  return <div className={now ? "now" : undefined}>{bits.length ? bits.map((b, i) => (b.c ? <span key={i} className={b.c}>{b.t}</span> : b.t)) : "\n"}</div>;
}, (a, b) => a.now === b.now && a.bits.length === b.bits.length && a.bits.every((x, i) => x.c === b.bits[i].c && x.t === b.bits[i].t));

/** Put an edit in the box the way typing does, so that Undo takes it back and the change is heard. */
function put(el: HTMLTextAreaElement, e: Edit) {
  el.setSelectionRange(e.from, e.to);
  const done = e.text ? document.execCommand("insertText", false, e.text) : e.from === e.to || document.execCommand("delete");
  if (!done) { el.setRangeText(e.text, e.from, e.to); el.dispatchEvent(new Event("input", { bubbles: true })); }
  el.setSelectionRange(e.start, e.end);
}

export function CodeArea({ ref, value, path, onText, line, className, onKeyDown, onScroll, ...rest }: Props) {
  const box = useRef<HTMLTextAreaElement>(null), copy = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => box.current!, []);
  const lang = languageForPath(path);
  const lines = useMemo(() => {
    if (value.length > MAX_HIGHLIGHT) return null;
    const l = linesOf(value, lang);
    return l.length > MAX_LINES ? null : l;
  }, [value, lang]);

  const follow = () => { if (box.current && copy.current) copy.current.style.transform = `translateY(${-box.current.scrollTop}px)`; };
  // The box gives up some width when its scrollbar comes: the copy has to wrap at the same place.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => { if (copy.current) copy.current.style.width = `${el.clientWidth}px`; follow(); };
    fit();
    const o = new ResizeObserver(fit);
    o.observe(el);
    return () => o.disconnect();
  }, [lines === null]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = box.current;
    if (el && copy.current && copy.current.style.width !== `${el.clientWidth}px`) copy.current.style.width = `${el.clientWidth}px`;
    follow();
  }, [value]);

  // Escape, then Tab, leaves the box: with Tab writing an indent there was no way out by keyboard.
  const leave = useRef(false);
  const key = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(e);
    const out = leave.current;
    leave.current = e.key === "Escape" || (out && e.key === "Shift");
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const el = e.currentTarget, a = el.selectionStart, b = el.selectionEnd, plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const edit = e.key === "Tab" && plain ? (out ? null : indent(value, a, b, e.shiftKey))
      : e.key === "Enter" && plain && !e.shiftKey ? newline(value, a, b)
        : e.key === "/" && (e.ctrlKey || e.metaKey) && !e.altKey ? toggleComment(value, a, b, lang)
          : plain ? wrap(value, a, b, e.key) : null;
    if (edit) { e.preventDefault(); put(el, edit); }
  };

  return (
    <div className={cn("code-area", lines && "code-lit", className)}>
      {lines && (
        <div className="code-under" aria-hidden>
          <div ref={copy} className="code-text">{lines.map((bits, i) => <Line key={i} bits={bits} now={line === i + 1} />)}</div>
        </div>
      )}
      <textarea
        {...rest}
        ref={box}
        value={value}
        onChange={(e) => onText(e.target.value, e.currentTarget)}
        onKeyDown={key}
        onScroll={(e) => { follow(); onScroll?.(e); }}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        className="code-text code-box"
      />
    </div>
  );
}
