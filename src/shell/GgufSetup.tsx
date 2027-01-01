"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useSettings } from "@/kernel/settings";
import {
  deviceFacts, ggufSupported, importGguf, isPhone, listGguf, loadGguf, reloadGguf, removeGguf, testRunGguf, unloadNow, type GgufEntry,
} from "@/kernel/gguf-core";
import { useGgufLive, useGgufSettings } from "@/kernel/gguf-state";
import { registerAiosModule } from "@/lib/aios-api";
import { contextFor, memoryAdvice, type GgufInfo } from "@/lib/gguf";
import { TEST_PROMPT, TEST_TOKENS, describeTestRun, type TestRunResult } from "@/lib/gguf-run";
import {
  DEFAULT_SETTINGS, FIELDS, clampSetting, contextChoices, diffLoadArgs, engineArgs, estimateMemory, isDefaultSettings, modelKey, rangeText, safePreset,
  type DeviceFacts, type FieldInfo, type GgufSettings,
} from "@/lib/gguf-settings";

const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/* Finger-sized: every control is at least 40 px high and wide, whatever the rest of the shell does to .os-btn or .os-input. */
const BTN = "os-btn !min-h-[40px] !min-w-[40px] !px-3 !py-1 text-[12px]";
const FIELD = "os-input !min-h-[40px] !py-1 text-[12px]";
const MUTED = "text-[10.5px] text-[var(--muted)]";

/** A number box that keeps what is typed until the person leaves it, then shows the value the engine will really get. */
function NumInput({ id, f, value, onCommit, describedBy }: { id: string; f: FieldInfo; value: number | null; onCommit: (v: number | null) => void; describedBy: string }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const commit = () => {
    const v = clampSetting(f.key, text) as number | null;
    setText(v === null ? "" : String(v));
    onCommit(v);
  };
  return (
    <input
      id={id} type="text" inputMode={f.kind === "float" ? "decimal" : "numeric"} autoComplete="off" spellCheck={false}
      className={FIELD} value={text} placeholder="default" aria-describedby={describedBy}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
    />
  );
}

function Row({ f, children, id }: { f: FieldInfo; children: ReactNode; id: string }) {
  return (
    <div className="mt-2" data-gguf-field={f.key}>
      <label htmlFor={id} className="flex flex-wrap items-center gap-x-1.5 text-[11px] font-medium">
        {f.label}
        {f.experimental && <span className="rounded border border-[var(--border)] px-1 text-[10px] font-normal text-[var(--muted)]">Experimental</span>}
      </label>
      {children}
      <div id={`${id}-help`} className={MUTED}>{f.help} {rangeText(f)}</div>
    </div>
  );
}

function Field({ f, st, set, info, device }: {
  f: FieldInfo; st: GgufSettings; set: (p: Partial<GgufSettings>) => void; info: GgufInfo | undefined; device: DeviceFacts;
}) {
  const id = useId();
  const help = `${id}-help`;
  const raw = st[f.key];
  if (f.key === "threads" && !device.isolated) {
    // Honest, not a control: wllama only starts more than one thread in a cross-origin isolated page.
    return (
      <div className="mt-2" data-gguf-field="threads">
        <div className="text-[11px] font-medium">Threads <span className="rounded border border-[var(--border)] px-1 text-[10px] font-normal text-[var(--muted)]">Experimental</span></div>
        <div className={MUTED}>One. This page is not cross-origin isolated, so the engine runs on one thread and a thread count would do nothing here.</div>
      </div>
    );
  }
  if (f.key === "contextLength") {
    const choices = contextChoices(info?.contextLength, st.contextLength);
    const auto = contextFor(info?.contextLength, device.phone);
    return (
      <Row f={f} id={id}>
        <select id={id} aria-describedby={help} className={FIELD} value={st.contextLength === null ? "" : String(st.contextLength)} onChange={(e) => set({ contextLength: clampSetting("contextLength", e.target.value) })}>
          <option value="">{`Automatic (${auto})`}</option>
          {choices.map((n) => <option key={n} value={String(n)}>{String(n)}</option>)}
        </select>
      </Row>
    );
  }
  if (f.kind === "choice") {
    return (
      <Row f={f} id={id}>
        <select id={id} aria-describedby={help} className={FIELD} value={raw === null ? "" : String(raw)} onChange={(e) => set({ [f.key]: clampSetting(f.key, e.target.value) } as Partial<GgufSettings>)}>
          {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </Row>
    );
  }
  return (
    <Row f={f} id={id}>
      <NumInput key={String(raw)} id={id} f={f} value={raw as number | null} describedBy={help} onCommit={(v) => set({ [f.key]: v } as Partial<GgufSettings>)} />
    </Row>
  );
}

const inGroup = (g: FieldInfo["group"]) => FIELDS.filter((f) => f.group === g);

/** Everything about one imported model: what it needs, how it is set, and loading it on purpose. */
function ModelPanel({ entry, phone }: { entry: GgufEntry; phone: boolean }) {
  const key = modelKey(entry.name, entry.size);
  const stored = useGgufSettings((s) => s.byModel[key]);
  const patch = useGgufSettings((s) => s.patch);
  const reset = useGgufSettings((s) => s.reset);
  const live = useGgufLive((s) => s.live);
  const status = useGgufLive((s) => s.status);
  const st = stored ?? DEFAULT_SETTINGS;
  const device = useMemo<DeviceFacts>(() => ({ ...deviceFacts(), phone }), [phone]);
  const [advanced, setAdvanced] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [working, setWorking] = useState<null | "load" | "test">(null);
  const [test, setTest] = useState<TestRunResult | null>(null);

  const mine = live && live.name === entry.name && live.size === entry.size ? live : null;
  const info = mine?.info ?? entry.info;
  const args = engineArgs(st, { trainedContext: info?.contextLength }, device);
  const est = estimateMemory(info, entry.size, args.load, device);
  const waiting = mine ? diffLoadArgs(mine.load, args.load) : [];
  const set = (p: Partial<GgufSettings>) => patch(key, p);

  const run = async (kind: "load" | "reload") => {
    setMsg(null); setTest(null); setWorking("load");
    try { await (kind === "load" ? loadGguf(entry.name) : reloadGguf(entry.name)); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
    finally { setWorking(null); }
  };
  const runTest = async () => { setWorking("test"); setTest(null); setTest(await testRunGguf()); setWorking(null); };
  const preset = safePreset(device);

  return (
    <div role="group" aria-label={`Settings for ${entry.name}`} className="mt-1.5 min-w-0 rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] p-2" data-gguf-panel={entry.name}>
      <div className={est.level === "ok" ? MUTED : "text-[10.5px] text-[var(--os-danger)]"} role={est.level === "ok" ? "status" : "alert"} data-gguf-memory={est.level}>
        {est.level === "ok" ? "" : "Warning. "}{est.text}
      </div>
      {args.notes.map((n) => <div key={n} className={`mt-1 ${MUTED}`}>{n}</div>)}

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {mine ? (
          <>
            <button className={BTN} disabled={working !== null} onClick={() => void run("reload")}>{waiting.length > 0 ? "Reload to apply changes" : "Reload"}</button>
            <button className={BTN} disabled={working !== null} onClick={() => { setMsg(null); setTest(null); void unloadNow().catch((e: unknown) => setMsg({ text: e instanceof Error ? e.message : String(e), bad: true })); }}>Unload</button>
          </>
        ) : (
          <button className={BTN} disabled={working !== null} onClick={() => void run("load")}>{working === "load" ? "Loading..." : "Load now"}</button>
        )}
      </div>
      <div className={`mt-1 ${MUTED}`} role="status" data-gguf-live={mine ? "loaded" : "idle"}>
        {working === "load" && status ? status
          : mine ? `Loaded in ${secs(mine.loadMs)} (timed by this page). The engine reports a context of ${mine.nCtx ?? "unknown"} and ${mine.threads ?? "unknown"} thread${mine.threads === 1 ? "" : "s"}.`
          : live ? `Not loaded. Loading this model unloads ${live.name}.`
          : "Not loaded. Nothing loads until you press Load now or send a message with this model."}
      </div>
      {waiting.length > 0 && <div className="mt-1 text-[10.5px] text-[var(--os-danger)]" role="status" data-gguf-waiting>{`Waiting for a reload: ${waiting.join("; ")}.`}</div>}
      {msg && <div className={`mt-1 text-[10.5px] ${msg.bad ? "text-[var(--os-danger)]" : "text-[var(--muted)]"}`} role={msg.bad ? "alert" : "status"}>{msg.text}</div>}

      {mine && (
        <div className="mt-2">
          <button className={BTN} disabled={working !== null} onClick={() => void runTest()}>{working === "test" ? "Running..." : "Test run"}</button>
          <div className={`mt-1 ${MUTED}`}>{`Sends "${TEST_PROMPT}" for at most ${TEST_TOKENS} tokens at temperature 0 and reports the engine's own speed figures. Nothing is saved.`}</div>
          {test && <div className={`mt-1 text-[10.5px] ${test.ok ? "text-[var(--text)]" : "text-[var(--os-danger)]"}`} role="status" data-gguf-test={test.ok ? "ok" : "failed"}>{describeTestRun(test, mine.loadMs)}</div>}
        </div>
      )}

      <div className="mt-2 grid gap-0">
        {FIELDS.filter((f) => f.group === "basic").map((f) => <Field key={f.key} f={f} st={st} set={set} info={info} device={device} />)}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button className={BTN} onClick={() => { set(preset); setMsg({ text: `Safe settings for this device applied: context ${preset.contextLength}, batch ${preset.batchSize}, micro-batch ${preset.microBatchSize}. They take effect when the model is loaded.`, bad: false }); }}>
          Use safe settings for this device
        </button>
        <button className={BTN} aria-expanded={advanced} aria-controls={`${key}-advanced`} onClick={() => setAdvanced((v) => !v)}>{advanced ? "Hide advanced" : "Advanced"}</button>
      </div>

      {advanced && (
        <div id={`${key}-advanced`} data-gguf-advanced>
          <div className={`mt-2 ${MUTED}`} data-gguf-experimental-note>Experimental means not yet tried against a real model: change one setting at a time, then load the model and use Test run to check.</div>
          <div className="mt-2 text-[11px] font-semibold">Replies</div>
          <div className={MUTED}>These apply to the next reply; leave one empty to use the engine&apos;s own value.</div>
          {inGroup("sampling").map((f) => <Field key={f.key} f={f} st={st} set={set} info={info} device={device} />)}
          <div className="mt-3 text-[11px] font-semibold">Memory and speed</div>
          <div className={MUTED}>These apply when the model is loaded. A bad combination can make the load fail; Reset to defaults undoes it.</div>
          {inGroup("memory").map((f) => <Field key={f.key} f={f} st={st} set={set} info={info} device={device} />)}
          <button className={`${BTN} mt-3`} disabled={isDefaultSettings(st)} onClick={() => { reset(key); setMsg({ text: "Back to the default settings for this model.", bad: false }); }}>Reset to defaults</button>
        </div>
      )}
    </div>
  );
}

/** Import a .gguf model from the device's own storage and choose it as the model.
 *  Runs entirely in the page (llama.cpp in WebAssembly): nothing is uploaded. */
export function GgufSetup() {
  const s = useSettings();
  const input = useRef<HTMLInputElement>(null);
  const [models, setModels] = useState<GgufEntry[] | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const supported = ggufSupported();
  const phone = isPhone();
  const refresh = useCallback(() => { void listGguf().then(setModels).catch(() => setModels([])); }, []);
  useEffect(() => { if (supported) refresh(); }, [supported, refresh]);
  // The app's own test seam (window.__aios): the saved settings and what is loaded, for scripts and agents.
  useEffect(() => { registerAiosModule("gguf", { settings: useGgufSettings, live: useGgufLive }); }, []);

  const choose = (name: string) => { s.setAI("provider", "gguf"); s.setAI("model", name); };
  const pick = async (file: File | undefined) => {
    if (!file) return;
    const advice = memoryAdvice(file.size, phone);
    setNote(advice.level === "ok" ? null : { text: advice.text, bad: advice.level === "too-big" });
    setBusy(0);
    try {
      const entry = await importGguf(file, setBusy);
      choose(entry.name);
      setNote({ text: `Imported ${entry.name}. ${advice.level === "ok" ? "" : advice.text}`.trim(), bad: false });
      refresh();
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : String(e), bad: true });
    } finally { setBusy(null); if (input.current) input.current.value = ""; }
  };

  return (
    <div className="mt-2 min-w-0 rounded-[calc(var(--radius)*0.5)] border border-[var(--border)] p-2 text-[11px]" data-gguf={supported ? "ready" : "unsupported"}>
      <div className="font-medium">Your own model file (provider: GGUF)</div>
      <div className="text-[var(--muted)]">
        {supported
          ? "Pick a .gguf model from this device (on an iPhone: Files, iCloud Drive or On My iPhone). It is copied into this app's private storage and runs here, offline, with nothing uploaded. Small models work best: about 1 GB or less, 4-bit (Q4)."
          : "This browser cannot keep a model file (it needs private file storage). A current Safari or Chrome can."}
      </div>
      {supported && (
        <>
          {/* No accept filter: iOS greys out files whose type it does not know, and .gguf is unknown to it.
              The file is checked by its first bytes instead. */}
          <input ref={input} type="file" className="hidden" aria-label="Model file" onChange={(e) => void pick(e.target.files?.[0])} />
          <button className={`${BTN} mt-1`} disabled={busy !== null} onClick={() => input.current?.click()}>
            {busy === null ? "Choose a .gguf file" : `Copying ${Math.round(busy * 100)}%`}
          </button>
          {busy !== null && <div className="mt-1 h-1 overflow-hidden rounded bg-[var(--border)]"><div className="h-full bg-[var(--accent)]" style={{ width: `${Math.round(busy * 100)}%` }} /></div>}
          {note && <div className={`mt-1 ${note.bad ? "text-[var(--os-danger)]" : "text-[var(--muted)]"}`} role={note.bad ? "alert" : "status"}>{note.text}</div>}
          {models && models.length > 0 && (
            <ul className="mt-1.5 grid gap-2">
              {models.map((m) => (
                <li key={`${m.name}:${m.size}`} className="min-w-0">
                  <div className="truncate" title={m.name}>{m.name} <span className="text-[var(--muted)]">{mb(m.size)}{m.info?.quant ? ` ${m.info.quant}` : ""}</span></div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <button className={BTN} aria-label={`Use ${m.name}`} aria-pressed={s.ai.provider === "gguf" && s.ai.model === m.name} onClick={() => choose(m.name)}>
                      {s.ai.provider === "gguf" && s.ai.model === m.name ? "In use" : "Use"}
                    </button>
                    <button className={BTN} aria-label={`Settings for ${m.name}`} aria-expanded={open === m.name} onClick={() => setOpen(open === m.name ? null : m.name)}>Settings</button>
                    <button className={BTN} aria-label={`Remove ${m.name}`} onClick={() => { void removeGguf(m.name).then(() => { if (open === m.name) setOpen(null); refresh(); }); }}>Remove</button>
                  </div>
                  {open === m.name && <ModelPanel entry={m} phone={phone} />}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
