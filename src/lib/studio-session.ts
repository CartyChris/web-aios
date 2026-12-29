/* What AI Studio's Build tab is working on, as plain data: the project, its versions and the
   form that made them. Kept apart from the window so a build outlives it, and saved so a
   reload does not cost the last project.

   PURE: the store that holds it is kernel/studio.ts. */
import { TARGETS, type ProjectFile } from "./scaffold";
import { MAX_BUILD_VERSIONS, type BuildVersion } from "./studio-kit";

export interface StudioProject {
  targetId: string;
  /** What is in the description box. */
  prompt: string;
  /** Set when the project is made, so editing the description does not rename it. */
  name: string;
  files: ProjectFile[] | null;
  versions: BuildVersion[];
  openFile: string | null;
  /** These exact files are in Files, the Library or an export. */
  saved: boolean;
  /** Why the project on screen may not be what was expected. "interrupted" is written when a
   *  run starts and cleared when it ends, so finding it after a reload means it never ended. */
  notice: "interrupted" | "too-big" | null;
}

export const blankProject = (targetId = "single-html", prompt = ""): StudioProject => ({
  targetId, prompt, name: "", files: null, versions: [], openFile: null, saved: false, notice: null,
});

export const projectName = (prompt: string): string =>
  (prompt.split(/[.\n]/)[0] || "project").replace(/[^\w -]/g, "").trim().slice(0, 40) || "project";

/** Replacing it would lose work that is nowhere else. */
export const isUnsaved = (p: StudioProject): boolean => !!p.files && !p.saved;

/* ── saving ──────────────────────────────────────────────────────────────── */

/** The browser's storage is shared by every app here, and holds about 5 MB. */
export const MAX_SESSION_CHARS = 1_500_000;

/* Files are never changed in place, so each is measured once: this runs on every keystroke. */
const measured = new WeakMap<object, number>();
function sizeOf(f: ProjectFile): number {
  let n = measured.get(f);
  if (n === undefined) measured.set(f, (n = JSON.stringify({ path: f.path, content: f.content }).length + 1));
  return n;
}
const sizeOfAll = (files: readonly ProjectFile[]) => files.reduce((n, f) => n + sizeOf(f), 0);
/** Room for the ids, times and braces around a version or the project. */
const WRAP = 200;

/** The part of a project that fits in storage: the files, then as many of the newest versions as
 *  there is room for. Files that do not fit on their own are left out, and the notice says so. */
export function fitProject(p: StudioProject, max = MAX_SESSION_CHARS): StudioProject {
  if (!p.files) return p.versions.length ? { ...p, versions: [] } : p;
  let left = max - WRAP - JSON.stringify([p.prompt, p.name]).length - sizeOfAll(p.files);
  if (left < 0) return { ...p, files: null, versions: [], openFile: null, notice: "too-big" };
  let from = p.versions.length;
  while (from > 0) {
    const v = p.versions[from - 1];
    left -= WRAP + JSON.stringify(v.label).length + sizeOfAll(v.files);
    if (left < 0) break;
    from--;
  }
  return from ? { ...p, versions: p.versions.slice(from) } : p;
}

/* ── reading back ────────────────────────────────────────────────────────── */

const MAX_FILES = 1000;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

function parseFiles(raw: unknown): ProjectFile[] | null {
  if (!Array.isArray(raw)) return null;
  const files = raw.slice(0, MAX_FILES).flatMap((f: Partial<ProjectFile> | null) =>
    f && typeof f.path === "string" && f.path && typeof f.content === "string" ? [{ path: f.path, content: f.content }] : []);
  return files.length ? files : null;
}

/** A saved project, checked. null when there is nothing usable in it. */
export function parseProject(raw: unknown): StudioProject | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const files = parseFiles(r.files);
  const versions = (Array.isArray(r.versions) ? r.versions : []).slice(-MAX_BUILD_VERSIONS).flatMap((v: Partial<BuildVersion> | null) => {
    const vf = parseFiles(v?.files);
    return v && vf && typeof v.id === "string" && typeof v.at === "number" ? [{ id: v.id, at: v.at, label: text(v.label, 200) || "Version", files: vf }] : [];
  });
  return {
    targetId: TARGETS.some((t) => t.id === r.targetId) ? (r.targetId as string) : "single-html",
    prompt: text(r.prompt, 20_000),
    name: text(r.name, 80),
    files,
    versions: files ? versions : [],
    openFile: files && files.some((f) => f.path === r.openFile) ? (r.openFile as string) : files?.[0].path ?? null,
    saved: !!files && r.saved === true,
    notice: r.notice === "interrupted" || r.notice === "too-big" ? r.notice : null,
  };
}
