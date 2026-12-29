"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  changeRepo, downloadPatch, downloadProject, flushRepos, listRepos, loadRepo, openFromGitHub, readFileOf, removeRepo, repoTitle, useRepos,
  type LoadedRepo, type RepoRow,
} from "@/kernel/repos";
import { changesOf, describeLeft, fitReply, keepLineEnds, makePatch, onlyWay, searchFiles, treeRows, workingFiles, MAX_PROJECT, MAX_PROJECTS, type RepoChange } from "@/lib/repo";
import { ASK_SYSTEM, EDIT_SYSTEM, askPrompt, chooseFiles, editPrompt, readAnswer, type Answer } from "@/lib/repo-ai";
import { explainVerdict } from "@/lib/ai-edit";
import { extractCode, explainNoCode, isCutOff } from "@/lib/extract-code";
import { offsetOfLine } from "@/lib/codefmt";
import { ask } from "@/lib/useAI";
import { cn } from "@/lib/cn";
import { relTime } from "@/lib/format";
import { DiffTable } from "@/shell/DiffTable";
import { Icon } from "@/shell/icons";
import { CopyButton, Empty, ErrorNote, Field, Markdown, Spinner } from "./_ui";

/* Code Studio on a whole project from GitHub: files, search, what changed, and questions to a
   model. The projects are in kernel/repos.ts, so two windows on one project show the same text. */

const BTN = "os-btn min-h-[28px] !py-1 text-[11px] pointer-coarse:min-h-[40px]";
const ROW = "flex min-h-[28px] w-full items-center gap-1.5 rounded px-1.5 text-left text-[11.5px] hover:bg-white/6 pointer-coarse:min-h-[40px]";
const ON = "!border-[var(--accent)] !bg-[var(--accent)]/16";
const words = (e: unknown) => (e instanceof Error ? e.message : "That did not work. Try again.");
const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;

interface Props {
  /** "" while no project is chosen. */
  id: string;
  file: string | null;
  onFile: (path: string | null) => void;
  onOpen: (id: string) => void;
  onBack: () => void;
}

export function ProjectStudio(props: Props) {
  const { id, onOpen, onBack } = props;
  const repo = useRepos((s) => (id ? s.loaded[id] : undefined)), problem = useRepos((s) => (id ? s.problem[id] : undefined));
  useEffect(() => { if (id && !repo && !problem) void loadRepo(id); }, [id, repo, problem]);
  if (!id || problem) return <Start problem={problem ?? null} onOpen={onOpen} onBack={onBack} />;
  if (!repo) return <div className="grid h-full place-items-center"><Spinner label="Opening the project" /></div>;
  return <Project {...props} repo={repo} />;
}

/* ── choosing one ────────────────────────────────────────────────────────── */

function Start({ problem, onOpen, onBack }: { problem: string | null; onOpen: (id: string) => void; onBack: () => void }) {
  const rows = useRepos((s) => s.rows);
  const [address, setAddress] = useState("");
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { listRepos().catch(() => { /* a private window has no database; opening one says so */ }); }, []);

  const open = async () => {
    if (!address.trim() || busy) return;
    setBusy(true); setError(null);
    try { onOpen((await openFromGitHub(address, branch)).id); } catch (e) { setError(words(e)); } finally { setBusy(false); }
  };
  const remove = async (r: RepoRow) => {
    if (!confirm(`Remove ${repoTitle(r.manifest)} from this browser?${r.changed ? ` Your changes to ${files(r.changed)} go with it.` : ""}`)) return;
    try { await removeRepo(r.id); } catch (e) { setError(words(e)); }
  };

  return (
    <div className="h-full overflow-y-auto p-3" data-project-start>
      <div className="mx-auto max-w-xl">
        <button className={cn(BTN, "mb-3")} onClick={onBack}>Back to single files</button>
        <ErrorNote error={error ?? problem} onDismiss={error ? () => setError(null) : undefined} />
        <form className="os-card mb-3" onSubmit={(e) => { e.preventDefault(); void open(); }}>
          <div className="mb-2 text-[13px] font-medium">Open from GitHub</div>
          <div className="mb-2 flex flex-wrap gap-2">
            <div className="min-w-[200px] flex-[2]">
              <Field label="Project"><input className="os-input w-full" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="owner/name, or an address on github.com" aria-label="Project address" autoCapitalize="none" autoCorrect="off" spellCheck={false} /></Field>
            </div>
            <div className="min-w-[120px] flex-1">
              <Field label="Branch"><input className="os-input w-full" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="The default one" aria-label="Branch" autoCapitalize="none" autoCorrect="off" spellCheck={false} /></Field>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className={BTN} data-variant="primary" disabled={busy || !address.trim()}>Open project</button>
            {busy && <Spinner label="Fetching from GitHub" />}
          </div>
          <p className="mt-2 text-[11.5px] text-[var(--muted)]">
            Public projects and gists only: no sign-in or token is asked for. Nothing is sent back to GitHub. You take your changes out as a patch or a zip.
          </p>
        </form>
        <div className="os-label mb-1">Projects in this browser</div>
        {rows?.length === 0 && <p className="text-[12px] text-[var(--muted)]">None yet.</p>}
        {(rows ?? []).map((r) => (
          <div key={r.id} className="os-card mb-1.5 flex flex-wrap items-center gap-1.5 !p-2">
            <div className="min-w-[140px] flex-1">
              <div className="truncate text-[12.5px]" title={r.id}>{repoTitle(r.manifest)}</div>
              <div className="text-[11px] text-[var(--muted)]">
                {[r.manifest.ref === "HEAD" ? "" : r.manifest.ref, files(r.manifest.files.length), r.changed ? `${r.changed} changed` : "", `opened ${relTime(r.openedAt)}`].filter(Boolean).join(", ")}
              </div>
            </div>
            <button className={BTN} aria-label={`Open ${repoTitle(r.manifest)}`} onClick={() => onOpen(r.id)}>Open</button>
            {r.changed > 0 && <button className={BTN} aria-label={`Download changes to ${repoTitle(r.manifest)}`} onClick={() => void downloadPatch(r.id)}>Download changes</button>}
            <button className={BTN} aria-label={`Remove ${repoTitle(r.manifest)}`} onClick={() => void remove(r)}>Remove</button>
          </div>
        ))}
        <p className="mt-2 text-[11.5px] text-[var(--muted)]">
          Up to {MAX_PROJECTS} projects of {MAX_PROJECT / 1024 / 1024} MB. They are not part of a backup, because they can be fetched again. Download your changes to keep them elsewhere.
        </p>
      </div>
    </div>
  );
}

/* ── one project ─────────────────────────────────────────────────────────── */

type View = "files" | "search" | "changes" | "ask";
const VIEWS: Array<[View, string]> = [["files", "Files"], ["search", "Search"], ["changes", "Changes"], ["ask", "Ask"]];
const KIND = { changed: "Changed", added: "Added", deleted: "Deleted", renamed: "Renamed" } as const;

interface Jump { path: string; line: number }
interface Reply extends Answer {
  /** The files that went along, and those that were too long to. */
  used: string[];
  tooLong: string[];
  cut: boolean;
  /** From the box under the editor, not from a question. */
  edit: boolean;
  /** The project as the model saw it. */
  base: LoadedRepo;
}

function Project({ id, file, onFile, onBack, onOpen, repo }: Props & { repo: LoadedRepo }) {
  const [tabs, setTabs] = useState<string[]>(file ? [file] : []);
  const [active, setActive] = useState<string | null>(file);
  const [view, setView] = useState<View>("files");
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jump, setJump] = useState<Jump | null>(null);
  const [reply, setReply] = useState<Reply | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => { stop.current?.abort(); }, []);

  // Typing must not wait for the lists around it.
  const edits = useDeferredValue(repo.edits);
  const all = useMemo(() => workingFiles(repo.original, edits), [repo.original, edits]);
  const paths = useMemo(() => all.map(([p]) => p), [all]);
  const changes = useMemo(() => changesOf(repo.original, edits), [repo.original, edits]);
  const shownTabs = tabs.filter((p) => readFileOf(repo, p) !== null);
  const open = active !== null && shownTabs.includes(active) ? active : shownTabs[shownTabs.length - 1] ?? null;
  const change = changes.find((c) => c.path === picked) ?? changes[0];

  const attempt = (fn: () => void): boolean => { try { fn(); setError(null); return true; } catch (e) { setError(words(e)); return false; } };
  const openFile = (path: string, line?: number) => {
    setTabs((t) => (t.includes(path) ? t : [...t, path]));
    setActive(path); onFile(path); setError(null);
    if (line) setJump({ path, line });
  };
  const closeTab = (path: string) => {
    const rest = shownTabs.filter((p) => p !== path);
    setTabs(rest);
    if (open === path) { const next = rest[rest.length - 1] ?? null; setActive(next); onFile(next); }
  };
  const newFile = () => {
    const path = prompt("Path of the new file, such as src/new.ts")?.trim();
    if (!path) return;
    if (readFileOf(repo, path) !== null || attempt(() => changeRepo(id, [[path, ""]]))) openFile(path);
  };
  const rename = (from: string) => {
    const to = prompt("New path", from)?.trim(), text = readFileOf(repo, from);
    if (!to || to === from || text === null) return;
    if (readFileOf(repo, to) !== null) { setError(`${to} already exists. Pick another name.`); return; }
    if (attempt(() => changeRepo(id, [[from, null], [to, text]]))) { setTabs((t) => t.map((p) => (p === from ? to : p))); setActive(to); onFile(to); }
  };
  const remove = (path: string) => { if (confirm(`Delete ${path}? Changes can bring it back.`)) attempt(() => changeRepo(id, [[path, null]])); };
  const revert = (c: RepoChange) => {
    if (confirm(c.kind === "added" ? `Remove ${c.path}? It is not in the original.` : `Go back to the original ${c.from ?? c.path}? Your changes to it are lost.`)) attempt(() => changeRepo(id, [[c.path, undefined], ...(c.from ? [[c.from, undefined] as const] : [])]));
  };

  /** Ask the model, with a way to stop it. Null when it was stopped or failed. */
  const call = async (label: string, system: string, content: string) => {
    const ctrl = new AbortController();
    stop.current = ctrl;
    setBusy(label); setError(null);
    try {
      const res = await ask({ messages: [{ role: "user", content }], system, maxTokens: 8000, signal: ctrl.signal });
      return ctrl.signal.aborted ? null : res;
    } catch (e) {
      if (!ctrl.signal.aborted) setError(words(e));
      return null;
    } finally { if (stop.current === ctrl) stop.current = null; setBusy(null); }
  };
  const editFile = async (path: string, instruction: string): Promise<boolean> => {
    const text = readFileOf(repo, path);
    if (text === null) return false;
    const res = await call(`Changing ${path}`, EDIT_SYSTEM, editPrompt(path, text, instruction, paths));
    if (!res) return false;
    const code = extractCode(res.text);
    if (!code) { setError(explainNoCode(res.text)); return false; }
    if (res.finish === "length" || isCutOff(res.text)) { setError(explainVerdict("cut", path)); return false; }
    const now = fitReply(text, code);
    if (now === text) { setError(`The model returned ${path} without a change.`); return false; }
    setReply({ prose: "", edits: [{ path, text: now }], refused: [], used: [path], tooLong: [], cut: false, edit: true, base: repo });
    setView("ask");
    return true;
  };
  const question = async (q: string) => {
    const chosen = chooseFiles(all, q, open);
    const res = await call(`Reading ${files(chosen.files.length)}`, ASK_SYSTEM, askPrompt(q, chosen.files, paths));
    if (!res) return;
    const used = chosen.files.map(([p]) => p);
    setReply({ ...readAnswer(res.text, new Map(all), new Set(used)), used, tooLong: chosen.tooLong, cut: res.finish === "length", edit: false, base: repo });
  };
  const settle = (path: string, accept: boolean) => {
    const e = reply?.edits.find((x) => x.path === path);
    if (!reply || !e || (accept && !attempt(() => changeRepo(id, [[path, e.text]])))) return;
    const left = reply.edits.filter((x) => x !== e);
    if (accept) { setTabs((t) => (t.includes(path) ? t : [...t, path])); setActive(path); onFile(path); }
    // After an edit from under the editor, the editor is where the person was.
    if (reply.edit && !left.length) { setReply(null); setView("files"); } else setReply({ ...reply, edits: left });
  };

  const m = repo.manifest, owner = m.gist ? "" : `${m.owner}/`;
  return (
    <div className="app-split flex h-full" data-project={id}>
      <div className="app-sidebar flex w-60 shrink-0 flex-col overflow-y-auto border-r border-[var(--border)]">
        <div className="shrink-0 border-b border-[var(--border)] p-2">
          <div className="mb-1 line-clamp-4 break-words text-[13px] font-medium leading-snug" title={id}>
            <span className="text-[11px] font-normal text-[var(--muted)]">{owner}</span><wbr />{repoTitle(m).slice(owner.length)}
          </div>
          <div className="mb-1.5 flex items-center gap-1">
            <div className="line-clamp-2 min-w-0 flex-1 break-words text-[10.5px] leading-tight text-[var(--muted)]" title={m.ref}>{[m.ref === "HEAD" ? "default branch" : m.ref, m.commit?.slice(0, 7)].filter(Boolean).join(", ")}</div>
            <button className={BTN} onClick={() => onOpen("")}>Projects</button>
            <button className={cn(BTN, "min-w-[28px] !px-1.5")} aria-label="Back to single files" title="Back to single files" onClick={onBack}><Icon name="close" size={11} /></button>
          </div>
          <div className="flex flex-wrap gap-1">
            {VIEWS.map(([v, label]) => (
              <button key={v} className={cn(BTN, "flex-auto !px-1.5 !text-[11.5px]", view === v && ON)} aria-pressed={view === v} onClick={() => setView(v)}>
                {label}{v === "changes" && changes.length ? ` ${changes.length}` : ""}
              </button>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {(view === "files" || view === "ask") && <Tree paths={paths} repo={repo} changes={changes} active={open} onOpen={(p) => { openFile(p); setView("files"); }} onNew={newFile} />}
          {view === "search" && <Search all={all} onOpen={openFile} />}
          {view === "changes" && (
            <>
              {changes.length === 0 && <p className="p-2 text-[11.5px] text-[var(--muted)]">Nothing has changed yet.</p>}
              {changes.map((c) => (
                <button key={c.path} className={cn(ROW, change === c && "bg-[var(--accent)]/16")} aria-pressed={change === c} onClick={() => setPicked(c.path)} title={c.from ? `${c.from} to ${c.path}` : c.path}>
                  <span className="min-w-0 flex-1 truncate">{c.path}</span>
                  <span className="shrink-0 text-[10px] text-[var(--muted)]">{KIND[c.kind]}</span>
                </button>
              ))}
            </>
          )}
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="shrink-0 px-2.5 pt-2 empty:hidden"><ErrorNote error={error} onDismiss={() => setError(null)} /></div>
        {view === "changes" ? (
          <Changes id={id} changes={changes} change={change} left={m.left.length} onRevert={revert} />
        ) : view === "ask" ? (
          <Ask repo={repo} reply={reply} busy={busy} onAsk={question} onStop={() => stop.current?.abort()} onSettle={settle} onOpen={(p) => { openFile(p); setView("files"); }} />
        ) : open === null ? (
          <Empty icon="folder" title="No file open" body="Pick a file on the left. What you change is kept in this browser and listed under Changes." />
        ) : (
          <>
            <div className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-[var(--border)] px-1.5 pt-1.5" role="tablist" aria-label="Open files">
              {shownTabs.map((p) => (
                <div key={p} className={cn("flex shrink-0 items-center rounded-t text-[11.5px]", open === p ? "bg-[var(--accent)]/16" : "hover:bg-white/6")}>
                  <button role="tab" aria-selected={open === p} className="min-h-[28px] pl-2 pr-1 pointer-coarse:min-h-[40px]" title={p} onClick={() => { setActive(p); onFile(p); }}>{p.split("/").pop()}{repo.edits.has(p) ? " *" : ""}</button>
                  <button className="min-h-[28px] min-w-[28px] opacity-60 hover:opacity-100 pointer-coarse:min-h-[40px] pointer-coarse:min-w-[40px]" aria-label={`Close ${p}`} onClick={() => closeTab(p)}><Icon name="close" size={11} className="mx-auto" /></button>
                </div>
              ))}
            </div>
            <Editor
              key={open}
              path={open}
              text={readFileOf(repo, open) ?? ""}
              jump={jump?.path === open ? jump : null}
              changed={repo.edits.has(open)}
              busy={busy}
              onText={(t) => attempt(() => changeRepo(id, [[open, t]]))}
              onRename={() => rename(open)}
              onDelete={() => remove(open)}
              onEdit={(instruction) => editFile(open, instruction)}
              onStop={() => stop.current?.abort()}
            />
          </>
        )}
      </div>
    </div>
  );
}

function Tree({ paths, repo, changes, active, onOpen, onNew }: { paths: string[]; repo: LoadedRepo; changes: RepoChange[]; active: string | null; onOpen: (p: string) => void; onNew: () => void }) {
  // What was opened or closed by hand. Otherwise the way to the open file is open, and folders with nothing beside them.
  const [byHand, setByHand] = useState<ReadonlyMap<string, boolean>>(new Map());
  const shown = useMemo(() => new Set([...[...onlyWay(paths), ...parents(active)].filter((d) => byHand.get(d) !== false), ...[...byHand].filter(([, on]) => on).map(([d]) => d)]), [byHand, active, paths]);
  const rows = useMemo(() => treeRows(paths, shown), [paths, shown]);
  const kinds = useMemo(() => new Map(changes.map((c) => [c.path, KIND[c.kind].toLowerCase()])), [changes]);
  const touched = useMemo(() => new Set(changes.flatMap((c) => [...parents(c.path), ...parents(c.from ?? null)])), [changes]);
  const toggle = (dir: string) => { const on = !shown.has(dir); setByHand((m) => new Map(m).set(dir, on)); };
  const left = repo.manifest.left;
  return (
    <>
      <button className={cn(BTN, "mb-1 w-full")} onClick={onNew}>New file</button>
      {rows.map((r) => {
        const mark = r.dir ? (touched.has(r.path) ? "changes inside" : undefined) : kinds.get(r.path);
        return (
          <button
            key={`${r.dir}${r.path}`}
            className={cn(ROW, !r.dir && active === r.path && "bg-[var(--accent)]/16")}
            style={{ paddingLeft: 6 + Math.min(r.depth, 10) * 12 }}
            title={r.path}
            aria-label={`${r.name}${r.dir ? " folder" : ""}${mark ? `, ${mark}` : ""}`}
            aria-expanded={r.dir ? shown.has(r.path) : undefined}
            data-path={r.path}
            data-mark={mark}
            onClick={() => (r.dir ? toggle(r.path) : onOpen(r.path))}
          >
            <Icon name={r.dir ? (shown.has(r.path) ? "chevronDown" : "chevronRight") : "file"} size={11} className="shrink-0 opacity-60" />
            <span className={cn("min-w-0 flex-1 truncate", mark && "text-[var(--accent)]")}>{r.name}</span>
            {mark && <span aria-hidden className="shrink-0 text-[10px] text-[var(--accent)]">{r.dir ? "*" : mark}</span>}
          </button>
        );
      })}
      {left.length > 0 && (
        <details className="mt-2 px-1.5 text-[11px] text-[var(--muted)]">
          <summary className="min-h-[28px] cursor-pointer py-1.5">{files(left.length)} left out: {describeLeft(left)}</summary>
          {left.slice(0, 100).map((l) => <div key={l.path} className="break-all py-0.5">{l.path}: {l.why}</div>)}
          {left.length > 100 && <div className="py-0.5">And {left.length - 100} more.</div>}
        </details>
      )}
    </>
  );
}
/** "a/b/c.ts" is in "a" and "a/b". */
function parents(path: string | null): string[] {
  const parts = (path ?? "").split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

function Search({ all, onOpen }: { all: Array<[string, string]>; onOpen: (path: string, line: number) => void }) {
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const wanted = useDeferredValue(query);
  const found = useMemo(() => searchFiles(all, wanted, matchCase), [all, wanted, matchCase]);
  return (
    <>
      <input className="os-input mb-1 w-full !py-1 text-[12px]" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find in all files" aria-label="Find in all files" spellCheck={false} />
      <label className="mb-1 flex min-h-[28px] items-center gap-1.5 text-[11px] pointer-coarse:min-h-[40px]"><input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} /> Match case</label>
      {wanted && <p className="mb-1 text-[11px] text-[var(--muted)]" role="status">{found.total === 0 ? "No matches." : `${found.total}${found.capped ? " or more" : ""} line${found.total === 1 ? "" : "s"} in ${files(found.files.length)}.${found.capped ? " Search for something longer to see the rest." : ""}`}</p>}
      {found.files.map((f) => (
        <div key={f.path} className="mb-1.5">
          <div className="truncate px-1.5 text-[11px] font-medium" title={f.path}>{f.path}</div>
          {f.lines.map((l) => (
            <button key={l.n} className={ROW} onClick={() => onOpen(f.path, l.n)} aria-label={`${f.path} line ${l.n}`}>
              <span className="w-8 shrink-0 text-right text-[10px] tabular-nums text-[var(--muted)]">{l.n}</span>
              <span className="min-w-0 flex-1 truncate font-[family-name:var(--font-mono)] text-[11px]">{l.text}</span>
            </button>
          ))}
          {f.more > 0 && <div className="px-1.5 text-[10.5px] text-[var(--muted)]">{f.more} more in this file</div>}
        </div>
      ))}
    </>
  );
}

function Editor({ path, text, jump, changed, busy, onText, onRename, onDelete, onEdit, onStop }: {
  path: string; text: string; jump: Jump | null; changed: boolean; busy: string | null;
  onText: (text: string) => void; onRename: () => void; onDelete: () => void; onEdit: (instruction: string) => Promise<boolean>; onStop: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [instruction, setInstruction] = useState("");
  // A text box only knows plain line ends. The file's own are put back on the way out.
  const shown = useMemo(() => text.replace(/\r\n?/g, "\n"), [text]);
  const latest = useRef(shown);
  useEffect(() => { latest.current = shown; });
  useEffect(() => {
    const el = box.current;
    if (!jump || !el) return;
    const at = offsetOfLine(latest.current, jump.line);
    el.focus();
    el.setSelectionRange(at, at);
    el.scrollTop = Math.max(0, (jump.line - 4) * (parseFloat(getComputedStyle(el).lineHeight) || 18));
  }, [jump]);
  const edit = async () => { if (instruction.trim() && !busy && await onEdit(instruction.trim())) setInstruction(""); };
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-1.5">
        <span className="min-w-[80px] flex-1 truncate text-[11px] text-[var(--muted)]" title={path}>{path}{changed ? ", changed" : ""}</span>
        <button className={BTN} onClick={onRename}>Rename</button>
        <button className={BTN} onClick={onDelete}>Delete</button>
      </div>
      <textarea
        ref={box}
        value={shown}
        aria-label={`Editing ${path}`}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        onChange={(e) => onText(keepLineEnds(text, e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            const el = e.currentTarget, { selectionStart: a, selectionEnd: b } = el;
            onText(keepLineEnds(text, `${shown.slice(0, a)}  ${shown.slice(b)}`));
            requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
          } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void flushRepos(); }
        }}
        className="min-h-0 flex-1 resize-none bg-transparent p-2.5 font-[family-name:var(--font-mono)] text-[12px] leading-[1.55] outline-none"
      />
      <form className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-[var(--border)] p-2" onSubmit={(e) => { e.preventDefault(); void edit(); }}>
        <input className="os-input min-w-[140px] flex-1 !py-1 text-[12px]" value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Tell the model what to change in this file" aria-label="Instruction for an AI edit" />
        {busy ? <><Spinner label={busy} /><button type="button" className={BTN} onClick={onStop}>Stop</button></>
          : <button type="submit" className={BTN} disabled={!instruction.trim()}>Propose</button>}
      </form>
    </>
  );
}

function Changes({ id, changes, change, left, onRevert }: { id: string; changes: RepoChange[]; change: RepoChange | undefined; left: number; onRevert: (c: RepoChange) => void }) {
  const patch = useMemo(() => makePatch(changes), [changes]);
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-1.5">
        {changes.length > 0 && <CopyButton text={patch} label="Copy patch" className="min-h-[28px] pointer-coarse:min-h-[40px]" />}
        <button className={BTN} disabled={!changes.length} onClick={() => void downloadPatch(id)}>Download patch</button>
        <button className={BTN} onClick={() => void downloadProject(id)}>Download project .zip</button>
        <span className="min-w-0 text-[10.5px] text-[var(--muted)]">
          {changes.length > 0 && "In your own copy of the project, run git apply with the patch. "}{left > 0 && `The zip is without the ${files(left)} that were left out.`}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {change ? (
          <>
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              <span className="min-w-0 flex-1 break-all text-[12px]">{change.from ? `${change.from} is now ${change.path}` : change.path}</span>
              <button className={BTN} aria-label={`Revert ${change.path}`} onClick={() => onRevert(change)}>Revert</button>
            </div>
            <DiffTable before={change.before} after={change.after} leftLabel="On GitHub" rightLabel="Yours" identical={change.before === change.after ? "The text is the same." : "Only line ends differ."} />
          </>
        ) : <Empty icon="check" title="No changes" body="Files you change, add, rename or delete are listed here, each next to its original." />}
      </div>
    </>
  );
}

function Ask({ repo, reply, busy, onAsk, onStop, onSettle, onOpen }: {
  repo: LoadedRepo; reply: Reply | null; busy: string | null;
  onAsk: (q: string) => Promise<void>; onStop: () => void; onSettle: (path: string, accept: boolean) => void; onOpen: (path: string) => void;
}) {
  const [q, setQ] = useState("");
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
      <form className="mb-2 flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (q.trim() && !busy) void onAsk(q.trim()); }}>
        <input className="os-input min-w-[160px] flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask about this project, or for a change to it" aria-label="Ask about this project" />
        {busy ? <button type="button" className={BTN} onClick={onStop}>Stop</button> : <button type="submit" className={BTN} data-variant="primary" disabled={!q.trim()}>Ask</button>}
      </form>
      {busy && <Spinner label={busy} />}
      {!reply && !busy && <p className="text-[12px] text-[var(--muted)]">The files that fit the question best are sent to your model with it. Nothing in the project changes until you accept it.</p>}
      {reply && !busy && (
        <div data-project-answer>
          {reply.prose && <Markdown text={reply.prose} />}
          {!reply.edit && (
            <div className="my-2 flex flex-wrap items-center gap-1 text-[11px] text-[var(--muted)]">
              <span>{reply.used.length ? "Files it read:" : "No file was sent."}</span>
              {reply.used.map((p) => <button key={p} className={BTN} onClick={() => onOpen(p)}>{p}</button>)}
              {reply.tooLong.length > 0 && <span>Too long to send: {reply.tooLong.join(", ")}.</span>}
            </div>
          )}
          {reply.cut && <p className="mb-2 text-[12px] text-[var(--os-warn)]">The answer reached its length limit, so its end is missing.</p>}
          {reply.refused.map((r) => <p key={r.path} className="mb-1 text-[11.5px] text-[var(--os-warn)]">A change to {r.path} was not taken: {r.why}.</p>)}
          {reply.edits.map((e) => {
            const now = readFileOf(repo, e.path);
            return (
              <section key={e.path} className="os-card mb-2 !p-2" aria-label={`Proposed change to ${e.path}`}>
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="min-w-0 flex-1 break-all text-[12px]">{e.path}{now === null ? ", a new file" : ""}</span>
                  <button className={BTN} data-variant="primary" aria-label={`Accept the change to ${e.path}`} onClick={() => onSettle(e.path, true)}>Accept</button>
                  <button className={BTN} aria-label={`Reject the change to ${e.path}`} onClick={() => onSettle(e.path, false)}>Reject</button>
                </div>
                {now !== readFileOf(reply.base, e.path) && <p className="mb-1.5 text-[11.5px] text-[var(--os-warn)]">You changed this file after asking. Accepting replaces it with the version on the right.</p>}
                <DiffTable before={now ?? ""} after={e.text} leftLabel="Now" rightLabel="Proposed" />
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
