/* ────────────────────────────────────────────────────────────────────────────
   Two-way folder sync between this OS and a folder on the person's computer.

   Three-way: each side's current content hash against the hashes both sides had
   the last time they agreed (the base). Changed on one side only: copy it across.
   Changed on both: a conflict, and both versions are kept (the computer's copy
   arrives beside the local one). Sync never deletes anything on either side: a
   file removed on one side stays removed there and is not copied back unless the
   other side changes it again.

   Hashes are SHA-256 of the UTF-8 bytes, first 32 hex digits, the same on both
   sides (the bridge's /tree computes them for files up to 5 MB).

   PURE.
   ──────────────────────────────────────────────────────────────────────────── */

export interface SideFile { path: string; sha?: string }
/** What both sides held the last time they agreed; null = gone from that side. */
export interface BaseEntry { l: string | null; r: string | null }
export type SyncKind = "push" | "pull" | "conflict" | "too-large";
export interface SyncAction { kind: SyncKind; path: string; copyPath?: string }
export interface SyncPlan { actions: SyncAction[]; nextBase: Record<string, BaseEntry>; inSync: number }

/** "notes/a.md" -> "notes/a (from computer).md" */
export function conflictCopyPath(p: string, label = "from computer"): string {
  const slash = p.lastIndexOf("/");
  const dir = p.slice(0, slash + 1), name = p.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${dir}${name.slice(0, dot)} (${label})${name.slice(dot)}` : `${dir}${name} (${label})`;
}

/** A relative path that cannot climb out of the synced folder. */
export function safeRelPath(p: string): boolean {
  return p.length > 0 && p.length < 1024 && !p.startsWith("/") && !p.split("/").some((s) => s === ".." || s === "." || s === "") && !/[\0\\]/.test(p);
}

export function planSync(local: SideFile[], remote: SideFile[], base: Record<string, BaseEntry>): SyncPlan {
  const L = new Map(local.filter((f) => safeRelPath(f.path)).map((f) => [f.path, f]));
  const R = new Map(remote.filter((f) => safeRelPath(f.path)).map((f) => [f.path, f]));
  const actions: SyncAction[] = [];
  const nextBase: Record<string, BaseEntry> = {};
  let inSync = 0;
  const taken = new Set([...L.keys(), ...R.keys()]);
  const paths = [...new Set([...L.keys(), ...R.keys(), ...Object.keys(base)])].sort();

  for (const path of paths) {
    const l = L.get(path), r = R.get(path), b = base[path];
    if (l && r) {
      if (!r.sha || !l.sha) { actions.push({ kind: "too-large", path }); if (b) nextBase[path] = b; continue; }
      if (l.sha === r.sha) { inSync++; nextBase[path] = { l: l.sha, r: r.sha }; continue; }
      const lChanged = !b || b.l !== l.sha, rChanged = !b || b.r !== r.sha;
      if (lChanged && !rChanged) { actions.push({ kind: "push", path }); nextBase[path] = { l: l.sha, r: l.sha }; }
      else if (!lChanged && rChanged) { actions.push({ kind: "pull", path }); nextBase[path] = { l: r.sha, r: r.sha }; }
      else {
        // Both changed since they last agreed: keep both, the local one wins the name.
        // An earlier conflict's copy may still be there, with someone's work in it.
        let copyPath = conflictCopyPath(path);
        for (let n = 2; taken.has(copyPath); n++) copyPath = conflictCopyPath(path, `from computer ${n}`);
        taken.add(copyPath);
        actions.push({ kind: "conflict", path, copyPath });
        nextBase[path] = { l: l.sha, r: l.sha };
        // No history for the copy: it is a new file here, and the next sync sends it
        // across like any other (a base with r: null would read as "deleted there").
      }
    } else if (l) {
      if (!l.sha) { actions.push({ kind: "too-large", path }); continue; }
      // Removed on the computer while unchanged here: respect it, remember it.
      if (b && b.r !== null && b.l === l.sha) { nextBase[path] = { l: l.sha, r: null }; continue; }
      if (b && b.r === null && b.l === l.sha) { nextBase[path] = b; continue; }
      actions.push({ kind: "push", path }); nextBase[path] = { l: l.sha, r: l.sha };
    } else if (r) {
      if (!r.sha) { actions.push({ kind: "too-large", path }); continue; }
      if (b && b.l !== null && b.r === r.sha) { nextBase[path] = { l: null, r: r.sha }; continue; }
      if (b && b.l === null && b.r === r.sha) { nextBase[path] = b; continue; }
      actions.push({ kind: "pull", path }); nextBase[path] = { l: r.sha, r: r.sha };
    }
    // In the base but on neither side: forgotten.
  }
  return { actions, nextBase, inSync };
}
