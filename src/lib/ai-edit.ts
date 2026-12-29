/* May a model's rewrite of a file go into the editor?

   The reply arrives seconds after it was asked for. By then another file can be open, or the
   text can have changed, and putting the reply in the editor would overwrite the wrong thing.

   PURE. */

export interface EditorState { path: string | null; text: string }
/** "cut": the reply is incomplete. "moved": another file is open, or none. "changed": the text is
 *  not what was sent. */
export type EditVerdict = "apply" | "cut" | "moved" | "changed";

/** `now` is null when the editor itself has been closed. */
export function judgeEdit(sent: EditorState, now: EditorState | null, cut: boolean): EditVerdict {
  if (cut) return "cut";
  if (!now || now.path !== sent.path) return "moved";
  return now.text === sent.text ? "apply" : "changed";
}

export function explainVerdict(why: Exclude<EditVerdict, "apply">, name: string): string {
  if (why === "cut") return `The reply reached its length limit before the end, so ${name} was left as it is.`;
  if (why === "moved") return `${name} was no longer open when the reply came, so it was left as it is.`;
  return `${name} changed while the model was writing, so your version was kept.`;
}

/** "/notes/plan.md" -> "/notes/plan (AI edit).md" */
export function besidePath(path: string): string {
  const m = /^(.*\/[^/]+?)(\.[^./]*)?$/.exec(path);
  return m ? `${m[1]} (AI edit)${m[2] ?? ""}` : `${path} (AI edit)`;
}

/** Take off a fence a model put round a whole document. The document's own closing fence stays. */
export function unwrapDocument(text: string): string {
  const m = /^\s*```(markdown|md)?[ \t]*\n([\s\S]*?)\n?```\s*$/.exec(text);
  // An unnamed fence with others inside is more likely the document's own first block.
  return m && (m[1] || !m[2].includes("```")) ? m[2] : text;
}
