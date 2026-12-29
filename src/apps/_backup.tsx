"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { backupParts, downloadBackup, measureParts, readBackupFile, restoreBackup, type Restored } from "@/kernel/backup";
import { downloadPatch, listRepos, repoTitle, useRepos } from "@/kernel/repos";
import { describeParts, type Opened, type PartInfo } from "@/lib/backup";
import { bytes } from "@/lib/format";
import { ErrorNote, Spinner } from "./_ui";

/* Settings > Storage: what each part of the desktop holds, one file with all of it, and
   putting that file back part by part (kernel/backup.ts). */

const Sizes = ({ part }: { part: PartInfo }) => (
  <>
    <span className="min-w-0 flex-1">
      <span className="block">{part.label}</span>
      {part.counts.length > 0 && <span className="block text-[11px] text-[var(--muted)]">{part.counts.join(", ")}</span>}
    </span>
    <span className="shrink-0 tabular-nums text-[var(--muted)]">{bytes(part.size)}</span>
  </>
);

interface Pending { backup: Opened; parts: PartInfo[]; line: string }

export function BackupPanel() {
  const [held, setHeld] = useState<PartInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<Pending | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<Restored | null>(null);

  useEffect(() => {
    let gone = false;
    void measureParts().then((p) => { if (!gone) setHeld(p); }, () => { if (!gone) setHeld([]); });
    return () => { gone = true; };
  }, []);

  const save = async () => {
    setBusy("Making the backup");
    await downloadBackup();
    setBusy(null);
  };
  const pick = async (f: File) => {
    setError(null); setFile(null); setBusy("Reading the backup");
    const r = await readBackupFile(f);
    setBusy(null);
    if (!r.ok) { setError(r.error); return; }
    const parts = backupParts(r.backup), at = r.backup.at;
    const made = at === null ? null : new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "long", ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
    setFile({ backup: r.backup, parts, line: describeParts(parts, made) });
    setChosen(new Set(parts.map((p) => p.id)));
  };
  const restore = async () => {
    if (!file) return;
    setError(null); setBusy("Restoring");
    const r = await restoreBackup(file.backup, chosen);
    setBusy(null);
    if (r.ok || r.reload) setResult(r); else setError(r.error);
  };
  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (!n.delete(id)) n.add(id); return n; });

  return (
    <div className="os-card mb-3" data-backup-panel>
      <div className="mb-1 font-medium text-[13px]">Backup</div>
      <p className="mb-2 text-[12px] text-[var(--muted)]">
        One file with everything listed here. It never holds API keys, passwords, the link to your computer, Rewind snapshots or downloaded
        models. Framed apps such as Claude Drive are included up to 50 MB, and Paint pictures up to 40 MB; you are told when something is left out.
        Projects opened from GitHub in Code Studio are left out, because they can be fetched again: download your changes to them here.
      </p>
      <ChangedProjects />
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <button className="os-btn min-h-[28px] text-[11px]" data-variant="primary" disabled={busy !== null} onClick={() => void save()}>Download full backup</button>
        <label className="os-btn min-h-[28px] cursor-pointer text-[11px]" data-restore-backup>
          Restore from backup
          <input
            type="file"
            accept="application/json,.json"
            className="sr-only"
            disabled={busy !== null}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pick(f); }}
          />
        </label>
        {busy && <Spinner label={busy} />}
      </div>
      <ErrorNote error={error} onDismiss={() => setError(null)} />

      {file && (
        <div className="mb-2 rounded border border-[var(--border)] p-2" data-restore-choice>
          <div className="mb-1 text-[12px] font-medium">This backup holds {file.line}</div>
          <p className="mb-1.5 text-[11.5px] text-[var(--muted)]">
            Choose what to restore. Each part replaces what is here now. The keys already in this browser stay.
            {file.backup.bad > 0 && ` ${file.backup.bad} part${file.backup.bad === 1 ? "" : "s"} of the file could not be read.`}
            {Object.keys(file.backup.left).length > 0 && " Some large files of framed apps are not in it; the copies here are kept."}
          </p>
          {file.parts.map((p) => (
            <label key={p.id} className="flex min-h-[28px] cursor-pointer items-center gap-2 py-0.5 text-[12px] pointer-coarse:min-h-[40px]">
              <input type="checkbox" checked={chosen.has(p.id)} disabled={busy !== null} onChange={() => toggle(p.id)} />
              <Sizes part={p} />
            </label>
          ))}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button className="os-btn min-h-[28px] text-[11px]" data-variant="primary" disabled={busy !== null || chosen.size === 0} onClick={() => void restore()}>
              Replace {chosen.size} part{chosen.size === 1 ? "" : "s"}
            </button>
            <button className="os-btn min-h-[28px] text-[11px]" disabled={busy !== null} onClick={() => setFile(null)}>Cancel</button>
          </div>
        </div>
      )}

      <div className="os-label mb-1">In this browser</div>
      {held === null ? <Spinner label="Measuring" /> : held.map((p) => <div key={p.id} className="flex items-center gap-2 py-0.5 text-[12px]"><Sizes part={p} /></div>)}
      {result && <RestoreDone result={result} />}
    </div>
  );
}

function ChangedProjects() {
  const rows = useRepos((s) => s.rows);
  useEffect(() => { listRepos().catch(() => { /* no database here: a private window */ }); }, []);
  return (rows ?? []).filter((r) => r.changed > 0).map((r) => (
    <div key={r.id} className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
      <span className="min-w-0 flex-1 truncate" title={r.id}>{repoTitle(r.manifest)}: {r.changed} changed file{r.changed === 1 ? "" : "s"}</span>
      <button className="os-btn min-h-[28px] text-[11px] pointer-coarse:min-h-[40px]" aria-label={`Download changes to ${repoTitle(r.manifest)}`} onClick={() => void downloadPatch(r.id)}>Download changes</button>
    </div>
  ));
}

/** Covers the desktop: from here on this tab saves nothing, so nothing should be typed in it. */
function RestoreDone({ result }: { result: Restored }) {
  const [undoing, setUndoing] = useState(false);
  const [failed, setFailed] = useState(false);
  const undo = async () => {
    if (!result.ok) return;
    setUndoing(true);
    if (await result.undo()) location.reload();
    else { setUndoing(false); setFailed(true); }
  };
  const title = result.ok ? "Backup restored" : "Not restored";
  return createPortal(
    <div className="fixed inset-0 z-[9990] grid place-items-center bg-black/60 p-3" onKeyDown={(e) => e.stopPropagation()}>
      <div role="alertdialog" aria-modal="true" aria-label={title} className="os-card w-[min(26rem,100%)]" style={{ background: "var(--panel-solid)" }} data-restore-done>
        <div className="mb-1 text-[14px] font-medium">{title}</div>
        <p className="mb-3 text-[12.5px] text-[var(--muted)]">
          {!result.ok ? `${result.error} Reload to go on.`
            : failed ? "The restore could not be undone. What was restored is still there."
            : "Reload to use it. You can undo it until then. API keys are never in a backup: add any that are missing in Settings."}
        </p>
        <div className="flex flex-wrap gap-1.5">
          <button autoFocus className="os-btn min-h-[28px] text-[12px]" data-variant="primary" disabled={undoing} onClick={() => location.reload()}>Reload</button>
          {result.ok && !failed && <button className="os-btn min-h-[28px] text-[12px]" disabled={undoing} onClick={() => void undo()}>Undo restore</button>}
          {undoing && <Spinner label="Putting it back" />}
        </div>
      </div>
    </div>,
    document.body,
  );
}
