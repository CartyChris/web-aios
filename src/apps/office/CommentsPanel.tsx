"use client";

import { useState } from "react";
import type { Comment } from "@/lib/office/comments";
import { relTime } from "@/lib/format";
import { cn } from "@/lib/cn";
import { Icon } from "@/shell/icons";

/** The comments beside a Writer document, in the order their text appears. `draft` is the text
 *  a new comment is being written about. */
export function CommentsPanel({ comments, draft, active, error, onAdd, onCancel, onJump, onResolve, onDelete, onClose }: {
  comments: Array<Comment & { quote: string }>;
  draft: string | null;
  active: string | null;
  error: string | null;
  onAdd: (text: string) => void;
  onCancel: () => void;
  onJump: (id: string) => void;
  onResolve: (id: string, done: boolean) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const submit = () => { if (text.trim()) { onAdd(text.trim()); setText(""); } };
  return (
    <aside className="flex max-h-[42%] w-full shrink-0 flex-col gap-2 overflow-y-auto border-t border-[var(--border)] p-2.5 text-[12px] sm:max-h-none sm:w-[250px] sm:border-l sm:border-t-0" data-writer-comments aria-label="Comments">
      <div className="flex items-center gap-1.5">
        <Icon name="chat" size={13} />
        <span className="flex-1 font-medium">Comments</span>
        <button className="os-btn !px-1.5 !py-0.5" onClick={onClose} aria-label="Close comments" title="Close comments"><Icon name="close" size={11} /></button>
      </div>
      {error && <p className="text-[11px] text-[var(--danger)]" role="alert">{error}</p>}
      {draft !== null && (
        <form className="grid gap-1.5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <p className="line-clamp-2 border-l-2 border-[var(--accent)] pl-1.5 text-[11px] text-[var(--muted)]">{draft}</p>
          <textarea
            className="os-input min-h-[56px] text-[12px]" autoFocus value={text} maxLength={5000} aria-label="New comment" placeholder="Write a comment"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}
          />
          <div className="flex gap-1">
            <button type="submit" className="os-btn !py-0.5 text-[11px]" data-variant="primary" disabled={!text.trim()}>Add comment</button>
            <button type="button" className="os-btn !py-0.5 text-[11px]" onClick={onCancel}>Cancel</button>
          </div>
        </form>
      )}
      {comments.map((c) => (
        <div key={c.id} className={cn("os-card grid gap-1 !p-2", c.done && "opacity-60", active === c.id && "!border-[var(--accent)]")} data-writer-comment={c.id}>
          <button className="min-h-[28px] text-left" onClick={() => onJump(c.id)} aria-label={`Go to the commented text: ${c.quote.slice(0, 80)}`}>
            <span className="line-clamp-2 border-l-2 border-[var(--border)] pl-1.5 text-[11px] text-[var(--muted)]">{c.quote.trim() || "(blank)"}</span>
          </button>
          <p className="whitespace-pre-wrap break-words">{c.text}</p>
          <div className="flex flex-wrap items-center gap-1">
            <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--muted)]">{[c.author, c.at && relTime(Date.parse(c.at)), c.done && "resolved"].filter(Boolean).join(", ")}</span>
            <button className="os-btn !py-0.5 text-[11px]" onClick={() => onResolve(c.id, !c.done)}>{c.done ? "Reopen" : "Resolve"}</button>
            <button className="os-btn !px-1.5 !py-0.5" onClick={() => onDelete(c.id)} aria-label="Delete this comment" title="Delete this comment"><Icon name="trash" size={11} /></button>
          </div>
        </div>
      ))}
      {!comments.length && draft === null && <p className="text-[11px] leading-snug text-[var(--muted)]">No comments yet. Select some text, then press Comment in the toolbar.</p>}
    </aside>
  );
}
