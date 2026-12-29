"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { ask } from "@/lib/useAI";
import { extractCode, explainNoCode } from "@/lib/extract-code";
import { getTarget, FILE_FORMAT, parseProjectFiles, mergeProject, type ProjectFile } from "@/lib/scaffold";
import { fixPrompt, pushBuildVersion, pushConsole, type ConsoleEntry } from "@/lib/studio-kit";
import { blankProject, fitProject, parseProject, projectName, type StudioProject } from "@/lib/studio-session";
import { importProblem, readImport, MAX_IMPORT_BYTES, type ImportedProject } from "@/lib/project-import";
import { listZip, readZip } from "@/lib/office/zipread";
import { readCapped } from "@/lib/read-capped";
import { uid } from "@/lib/format";
import { batchedStorage } from "./storage";
import { followTabs } from "./follow-tabs";
import { useJobs } from "./jobs";
import { bus } from "./bus";

/* ────────────────────────────────────────────────────────────────────────────
   AI Studio's Build tab, apart from its window.

   A build takes minutes and costs money. It used to live in the component, so
   opening the Library, or closing the window, dropped the project, its versions
   and whatever was still running. Here the work belongs to the page: the window
   shows it, and can come and go.

   Two stores, because only one is saved. The project is; the run (streamed
   text, the preview's console) changes many times a second and means nothing
   after a reload.
   ──────────────────────────────────────────────────────────────────────────── */

const SINGLE_HTML_BRIEF = `You are Web-AIOS AI Studio. You produce complete, self-contained single-file HTML applications.

Hard requirements:
- ONE HTML document, fully self-contained. No build step, no external scripts, no CDN.
- Inline all CSS and JS. Works when opened straight from a file.
- Responsive: genuinely usable at 380px wide and at 1400px.
- Read --bg, --text and --accent from the parent where sensible, with your own fallbacks, so it matches the host theme.
- Keyboard accessible. Touch targets at least 44px.
- No network calls unless the app is explicitly about the network.
- Output ONLY the HTML document inside one fenced code block.`;

export const PASSES: Record<string, { label: string; icon: string; prompt: string }> = {
  polish: { label: "Polish", icon: "brush", prompt: "You are a frontend graphics specialist. Raise the visual quality: typography, spacing, colour, depth, motion, empty states. Keep every behaviour working." },
  features: { label: "Add features", icon: "plus", prompt: "You are a product engineer. Add the features this is obviously missing — persistence, settings, keyboard support, progression, undo. Preserve every existing control." },
  bugfix: { label: "Fix bugs", icon: "check", prompt: "You are a debugging engineer. Find and fix runtime errors, race conditions and edge cases without changing features." },
  mobile: { label: "Make it mobile", icon: "home", prompt: "Make this work properly on a phone: touch targets at least 44px, no horizontal scroll at 380px, safe-area padding, no hover-only interactions. Keep desktop behaviour intact." },
  perf: { label: "Make it fast", icon: "spark", prompt: "You are a performance engineer. Remove layout thrash, unnecessary re-renders and O(n²) work. Do not change behaviour or visual design." },
  a11y: { label: "Accessibility", icon: "eye", prompt: "You are an accessibility engineer. Add semantic elements, labels, focus management, roles and visible focus rings. Keep the design." },
};

/* ── the project ─────────────────────────────────────────────────────────── */

interface StudioState {
  project: StudioProject;
  /** Which window last handed over a prompt, and what it was, so a reload does not put it back
   *  over what was typed since. */
  took: string;
}

export const useStudio = create<StudioState>()(
  persist((): StudioState => ({ project: blankProject(), took: "" }), {
    name: "webaios.studio-project.v1",
    storage: batchedStorage<StudioState>(),
    partialize: (s) => ({ project: fitProject(s.project), took: s.took }),
    merge: (saved, current) => {
      const s = saved as Partial<StudioState> | undefined;
      return { project: parseProject(s?.project) ?? current.project, took: typeof s?.took === "string" ? s.took : "" };
    },
  }),
);
// Each tab works on its own project. The one saved last is there after a reload.
followTabs(useStudio, { own: ["project", "took"] });

const project = () => useStudio.getState().project;
export const patchProject = (patch: Partial<StudioProject>) => useStudio.setState((s) => ({ project: { ...s.project, ...patch } }));

/** An idea handed over by another app. Taken once per window. */
export function takePrompt(prompt: string, windowId = "") {
  const key = `${windowId}:${prompt}`;
  if (useStudio.getState().took === key) return;
  useStudio.setState((s) => ({ took: key, project: { ...s.project, prompt } }));
}

/** The one way files change as a step: the project and a version. A rollback
 *  APPENDS a version with the old content, so it is itself undoable. */
export function commitFiles(files: ProjectFile[], label: string, patch: Partial<StudioProject> = {}) {
  useStudio.setState((s) => ({
    project: { ...s.project, saved: false, ...patch, files, versions: pushBuildVersion(patch.versions ?? s.project.versions, { id: uid("bv"), at: Date.now(), label, files }) },
  }));
}

export function editFile(path: string, content: string) {
  const files = project().files;
  if (files) patchProject({ files: files.map((f) => (f.path === path ? { ...f, content } : f)), saved: false });
}

/** Drop the project and start on another target. The description stays. */
export function startOver(targetId: string) {
  if (useStudioRun.getState().busy) return;
  patchProject({ ...blankProject(targetId, project().prompt) });
  setRun({ error: null, message: null, view: "preview", ...CLEAN, started: false });
}

/* ── opening a project the person has ────────────────────────────────────── */

const TOO_BIG = `AI Studio opens projects of up to ${MAX_IMPORT_BYTES / 1024 / 1024} MB, and this one is bigger. Leave out folders such as node_modules, .git and dist, then try again.`;

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes.slice().buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  // An archive can lie about its sizes, so stop where the limit is and not where it says.
  const out = await readCapped(stream, MAX_IMPORT_BYTES);
  if (!out) throw new Error(TOO_BIG);
  return out;
}

/** Read a .zip, or several loose files. Throws, in words for the person, when it cannot be opened. */
export async function readProject(picked: File[]): Promise<ImportedProject> {
  const bytesOf = async (f: File) => new Uint8Array(await f.arrayBuffer());
  const check = (list: Array<{ path: string; size: number }>) => { const p = importProblem(list); if (p) throw new Error(p); };
  const zip = picked.length === 1 && /\.zip$/i.test(picked[0].name) ? picked[0] : null;
  if (zip) {
    if (zip.size > 2 * MAX_IMPORT_BYTES) throw new Error(TOO_BIG);
    const bytes = await bytesOf(zip);
    check(listZip(bytes));
    return readImport(zip.name, await readZip(bytes, inflate, { maxEntryBytes: MAX_IMPORT_BYTES, maxTotalBytes: 2 * MAX_IMPORT_BYTES }));
  }
  if (picked.some((f) => /\.zip$/i.test(f.name))) throw new Error("Choose one .zip, or several files that are not zipped.");
  const pathOf = (f: File) => f.webkitRelativePath || f.name;
  check(picked.map((f) => ({ path: pathOf(f), size: f.size })));
  const page = picked.find((f) => /\.html?$/i.test(f.name) && picked.length === 1);
  return readImport(page?.name ?? "Imported project", await Promise.all(picked.map(async (f): Promise<[string, Uint8Array]> => [pathOf(f), await bytesOf(f)])));
}

/** Show it as the current project, in place of the last one. */
export function openProject(p: ImportedProject, source: string) {
  if (useStudioRun.getState().busy) { setRun({ message: "Something is still running. Stop it, then import again." }); return; }
  if (!p.files.length) { setRun({ error: "There are no text files in there to open." }); return; }
  const first = ["index.html", "README.md"].map((n) => p.files.find((f) => f.path === n)?.path).find(Boolean) ?? p.files[0].path;
  // The person has these files, so nothing is lost if they go. A change makes it unsaved.
  commitFiles(p.files, `Imported: ${source}`, { ...blankProject(p.targetId, project().prompt), name: p.name, openFile: first, saved: true });
  const left = p.skipped.length ? ` Left out ${p.skipped.length} that ${p.skipped.length === 1 ? "is" : "are"} not text or may hold keys, so an export will not have ${p.skipped.length === 1 ? "it" : "them"}: ${p.skipped.slice(0, 5).join(", ")}${p.skipped.length > 5 ? " and more" : ""}.` : "";
  setRun({ error: null, message: `Opened ${p.files.length} file${p.files.length === 1 ? "" : "s"}.${left}`, view: "preview" });
  rerun();
}

/* ── the run ─────────────────────────────────────────────────────────────── */

type Line = ConsoleEntry & { count: number };

interface StudioRun {
  /** Which step is running: "Building", "autofix" or a PASSES id. */
  busy: string | null;
  stream: string;
  error: string | null;
  message: string | null;
  autoFix: { attempt: number; max: number } | null;
  view: "preview" | "code" | "diff";
  /** The preview runs only once asked to, or after a build in this page: a project that hangs
   *  its tab must not do it again on every reload. */
  started: boolean;
  /** Minted per run. The preview's messages are taken only with it. */
  token: string;
  /** The run whose preview has finished loading. */
  loaded: string;
  console: Line[];
  runtimeError: string | null;
}

const CLEAN = { console: [] as Line[], runtimeError: null, loaded: "" };

export const useStudioRun = create<StudioRun>()(() => ({
  busy: null, stream: "", error: null, message: null, autoFix: null, view: "preview", started: false, token: uid("run"), ...CLEAN,
}));
export const setRun = (patch: Partial<StudioRun>) => useStudioRun.setState(patch);

/** Re-run the preview from a clean console. */
export const rerun = () => setRun({ ...CLEAN, token: uid("run"), started: true });
/** The preview has gone (its window closed), so what it said no longer describes anything. */
export const previewGone = () => setRun(CLEAN);
export const logLine = (e: ConsoleEntry) =>
  useStudioRun.setState((s) => ({ console: pushConsole(s.console, e), runtimeError: s.runtimeError ?? (e.level === "error" ? e.text : null) }));

let ctrl: AbortController | null = null;
let windows = 0;
/** Says that a Build tab is on screen. Returns what to call when it goes. */
export function attach() { windows++; return () => { windows--; previewGone(); }; }

export const stopStudio = () => ctrl?.abort();

type Report = (progress: number | undefined, detail?: string) => void;

/** Run one step as a job that can be stopped. True when it finished. */
async function run(busy: string, title: string, detail: string | undefined, windowId: string | undefined, work: (report: Report, signal: AbortSignal) => Promise<void>): Promise<boolean> {
  if (useStudioRun.getState().busy) return false;
  const mine = (ctrl = new AbortController());
  const target = { appId: "studio", args: { tab: "build" }, windowId };
  setRun({ busy, error: null, message: null, stream: "" });
  patchProject({ notice: "interrupted" });
  const id = useJobs.getState().start({ kind: "ai", title, detail, target, actions: [{ id: "stop", label: "Stop", run: () => mine.abort() }] });
  try {
    await work((progress, d) => useJobs.getState().update(id, { progress, ...(d ? { detail: d } : {}) }), mine.signal);
    useJobs.getState().finish(id, "done");
    if (!windows && busy !== "autofix") bus.emit("notify", { title: `${title} is finished`, body: "Open AI Studio to see it.", kind: "success", target });
    return true;
  } catch (e) {
    if (mine.signal.aborted) {
      useJobs.getState().remove(id);
      setRun({ message: "Stopped. Nothing from the unfinished step was kept." });
    } else {
      const error = e instanceof Error ? e.message : "That did not work.";
      useJobs.getState().finish(id, "error", error);
      setRun({ error });
    }
    return false;
  } finally {
    ctrl = null;
    setRun({ busy: null, stream: "", autoFix: null });
    patchProject({ notice: null });
  }
}

/** Stream one reply, counting it on the job. The count is real; a percentage would be a guess,
 *  so there is none. */
async function reply(system: string, content: string, maxTokens: number, signal: AbortSignal, onChars: (n: number) => void): Promise<string> {
  let reported = 0;
  setRun({ stream: "" });
  const res = await ask({
    messages: [{ role: "user", content }], system, maxTokens, signal,
    onDelta: (_d, full) => {
      if (signal.aborted) return;
      setRun({ stream: full });
      if (full.length - reported >= 800) { reported = full.length; onChars(full.length); }
    },
  });
  // Some providers end quietly when stopped, with half an answer.
  signal.throwIfAborted();
  return res.text;
}
const chars = (n: number) => `${n.toLocaleString()} chars received`;

export async function generate(windowId?: string) {
  const { prompt, targetId } = project();
  if (!prompt.trim()) return;
  const target = getTarget(targetId), name = projectName(prompt), label = `Built: ${prompt.slice(0, 40)}`;
  await run("Building", `AI Studio: building ${name}`, target.name, windowId, async (report, signal) => {
    const base = target.base(name), count = (n: number) => report(undefined, chars(n));
    if (target.id === "single-html") {
      const text = await reply(SINGLE_HTML_BRIEF, prompt, 16000, signal, count);
      const code = extractCode(text);
      if (!code) throw new Error(explainNoCode(text));
      commitFiles([{ path: "index.html", content: code }, ...base], label, { name, openFile: "index.html" });
    } else {
      const written = parseProjectFiles(await reply(
        `${target.brief}\n\n${FILE_FORMAT}\n\nThese files already exist and are correct — do NOT rewrite them: ${base.map((f) => f.path).join(", ")}.\nAt minimum write: ${target.expects.join(", ")}.`,
        `Build: ${prompt}`, 24000, signal, count,
      ));
      if (!written.length) throw new Error("No files came back in the expected format. Try again, or pick a stronger model in Settings.");
      commitFiles(mergeProject(base, written), label, { name, openFile: written[0].path });
    }
    setRun({ view: "preview" });
    rerun();
  });
}

/** Files a model has no use for when it changes the project. */
const NOT_SENT = /(^|\/)(README\.md|\.gitignore|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;

/** Around 200,000 tokens, more than most models read. */
const MAX_SENT = 800_000;

/** One refinement over the CURRENT files, so the fix loop's second attempt sees the first one's
 *  result. Multi-file projects send the whole tree and get the changed files back — a patch
 *  format would be cheaper and is exactly where models produce half-applied edits. */
async function passOnce(kind: string, instruction: string, signal: AbortSignal, onChars: (n: number) => void) {
  const { files, targetId } = project();
  if (!files) throw new Error("Nothing built yet.");
  const label = PASSES[kind]?.label ?? "Custom change";
  if (targetId === "single-html") {
    const text = await reply(`${instruction}\n\nOutput only the complete updated HTML document in one fenced code block.`, files.find((f) => f.path === "index.html")?.content ?? "", 16000, signal, onChars);
    const code = extractCode(text);
    if (!code) throw new Error(explainNoCode(text));
    commitFiles(files.map((f) => (f.path === "index.html" ? { ...f, content: code } : f)), label);
  } else {
    const source = files.filter((f) => !NOT_SENT.test(f.path)).map((f) => `=== ${f.path} ===\n${f.content}`).join("\n");
    if (source.length > MAX_SENT) throw new Error(`This project is too big to send to a model in one go (${Math.round(source.length / 1000).toLocaleString()} thousand characters). Edit its files here by hand, or import only the part to change.`);
    const changed = parseProjectFiles(await reply(`${instruction}\n\n${FILE_FORMAT}\n\nReturn ONLY the files you actually changed. Write each one in full.`, source, 24000, signal, onChars));
    if (!changed.length) throw new Error("That pass returned no files.");
    commitFiles(mergeProject(files, changed), label);
  }
}

const named = () => project().name || projectName(project().prompt);

export async function pass(kind: string, custom?: string, windowId?: string) {
  if (!project().files) return;
  await run(kind, `AI Studio: ${PASSES[kind]?.label ?? "custom change"} on ${named()}`, undefined, windowId, async (report, signal) => {
    await passOnce(kind, custom ?? PASSES[kind].prompt, signal, (n) => report(undefined, chars(n)));
    rerun();
  });
}

/** What the preview reported, as an instruction. The failure text is far better evidence than
 *  "fix bugs". Empty when it reported nothing. */
function problems(): string {
  const { console: log, runtimeError } = useStudioRun.getState();
  return fixPrompt(log) || (runtimeError ? fixPrompt([{ level: "error", text: runtimeError }]) : "");
}

export function repair(windowId?: string) {
  const p = problems();
  if (p) void pass("bugfix", p, windowId);
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((res, rej) => {
  const stop = () => { clearTimeout(t); rej(signal.reason); };
  const t = setTimeout(() => { signal.removeEventListener("abort", stop); res(); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});

/** Give the new build time to load and report before judging it. False when no preview ran it:
 *  silence from a closed window is not a clean run. */
async function settled(signal: AbortSignal): Promise<boolean> {
  const seen = () => { const s = useStudioRun.getState(); return s.loaded === s.token; };
  for (let i = 0; i < 30 && !seen(); i++) await sleep(500, signal);
  if (seen()) await sleep(3000, signal);
  return seen();
}

/**
 * The fix loop: send the console errors, re-run the preview, wait for it to
 * report, and go again while errors remain — up to `max` attempts. Progress
 * is attempts made out of attempts allowed, which is a real fraction.
 */
export async function autoFix(windowId?: string, max = 3) {
  if (!project().files) return;
  type Left = "none" | "errors" | "unknown";
  let left = "errors" as Left;
  const ok = await run("autofix", `AI Studio: fixing ${named()}`, undefined, windowId, async (report, signal) => {
    for (let attempt = 1; attempt <= max; attempt++) {
      const p = problems();
      if (!p) { left = "none"; return; }
      setRun({ autoFix: { attempt, max }, view: "preview" });
      report((attempt - 1) / max, `Attempt ${attempt} of ${max}`);
      await passOnce("bugfix", p, signal, () => {});
      rerun();
      if (!(await settled(signal))) { left = "unknown"; return; }
    }
    left = problems() ? "errors" : "none";
  });
  if (!ok) return;
  const [title, body] = {
    none: ["No errors left in the preview", undefined],
    errors: ["Errors remain after the fix attempts", "Open the console to see what is still failing."],
    unknown: ["The fix was made but not checked", "The preview was closed or did not finish loading, so errors may remain."],
  }[left];
  bus.emit("notify", { title, body, kind: left === "none" ? "success" : "warn", target: { appId: "studio", args: { tab: "build" }, windowId } });
}
