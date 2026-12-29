"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppProps } from "@/kernel/types";
import { floodFill, hexToRgba, toHex } from "@/lib/paint";
import { isPicture, letterSize, newest, tooBigForFiles, type DrawingMeta } from "@/lib/paint-doc";
import { isTrashed, uniquePath } from "@/lib/vfsops";
import { relTime } from "@/lib/format";
import { bus } from "@/kernel/bus";
import { notifySaved, useVFS } from "@/kernel/vfs";
import { Icon } from "@/shell/icons";
import { useKeys, useSize } from "./_games";
import { keepPicture, listDrawings, type Keeper } from "./_paintStore";

/* Paint. One canvas of real pixels, a second one over it for shapes while they are dragged,
   and undo as whole pictures (there are never more than 25). The picture in progress is kept
   by _paintStore.ts, so closing the window or the browser does not lose it. */

type Tool = "pen" | "marker" | "spray" | "eraser" | "line" | "rect" | "oval" | "text" | "fill" | "pick";
const TOOLS: Array<[Tool, string, string]> = [["pen", "Pen", "P"], ["marker", "Marker", "M"], ["spray", "Spray", "S"], ["eraser", "Eraser", "E"], ["line", "Line", "L"], ["rect", "Box", "R"], ["oval", "Oval", "O"], ["text", "Text", "T"], ["fill", "Fill", "F"], ["pick", "Pick colour", "I"]];
const SWATCH = ["#111827", "#6b7280", "#ffffff", "#ef4444", "#f97316", "#facc15", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899", "#92400e"];
const GLYPH: Record<Tool, string> = { pen: "M4 20l1-5L16 4l4 4L9 19z", marker: "M5 20h6M8 16l-2-4 9-9 5 5-9 9z", spray: "M8 9h6v12H8zM9 9V6h4v3M17 5h.01M20 3h.01M20 7h.01M17 9h.01", eraser: "M8 20h12M5 15l9-9 6 6-8 8H9z", line: "M5 19L19 5", rect: "M4 6h16v12H4z", oval: "M12 5c5 0 8 3 8 7s-3 7-8 7-8-3-8-7 3-7 8-7z", text: "M5 6V4h14v2M12 4v16M9 20h6", fill: "M5 11l7-7 7 7-7 7zM5 11h14M20 15c1.500 2 1.500 4 0 4s-1.500-2 0-4z", pick: "M4 20l2-6 8-8 4 4-8 8zM14 6l2-2 4 4-2 2" };
const W = 1280, H = 800;

export default function Paint({ win }: AppProps) {
  const base = useRef<HTMLCanvasElement>(null), over = useRef<HTMLCanvasElement>(null), wrap = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null);
  const { w, h } = useSize(wrap), scale = Math.max(0.05, Math.min((w - 12) / W, (h - 12) / H));
  const [tool, setTool] = useState<Tool>("pen"), [color, setColor] = useState("#111827"), [size, setSize] = useState(6), [solid, setSolid] = useState(false);
  const past = useRef<ImageData[]>([]), future = useRef<ImageData[]>([]), [can, setCan] = useState({ undo: false, redo: false });
  const ctx = () => base.current!.getContext("2d", { willReadFrequently: true })!;
  const keeper = useRef<Keeper | null>(null);
  /** The file in Files this picture was saved to, so saving again updates it. */
  const [path, setPath] = useState<string | null>(null);
  const [typing, setTyping] = useState<{ x: number; y: number } | null>(null);
  const [shelf, setShelf] = useState<{ files: string[]; drawings: DrawingMeta[] } | null>(null);
  const note = useCallback(() => setCan({ undo: past.current.length > 0, redo: future.current.length > 0 }), []);
  const keep = useCallback(() => { past.current.push(ctx().getImageData(0, 0, W, H)); if (past.current.length > 25) past.current.shift(); future.current = []; note(); keeper.current?.changed(); }, [note]);
  useEffect(() => {
    const c = ctx(), k = keepPicture(c.canvas, win.id);
    let gone = false;
    c.fillStyle = "#ffffff"; c.fillRect(0, 0, W, H);
    keeper.current = k;
    k.begin().then((img) => { if (img && !gone) c.drawImage(img, 0, 0); }, () => { /* no storage: a blank canvas still paints */ });
    return () => { gone = true; k.stop(); keeper.current = null; };
  }, [win.id]);
  const step = (from: typeof past, to: typeof past) => { const img = from.current.pop(); if (!img) return; to.current.push(ctx().getImageData(0, 0, W, H)); ctx().putImageData(img, 0, 0); note(); keeper.current?.changed(); };
  const clear = () => { keep(); setPath(null); const c = ctx(); c.fillStyle = "#ffffff"; c.fillRect(0, 0, W, H); };
  const save = () => base.current?.toBlob((b) => { if (!b) return; const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "painting.png"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); });
  const draw = (img: ImageBitmap | HTMLImageElement) => { const k = Math.min(1, W / img.width, H / img.height); ctx().drawImage(img, (W - img.width * k) / 2, (H - img.height * k) / 2, img.width * k, img.height * k); keeper.current?.changed(); };
  const place = async (f: Blob | undefined) => { if (!f?.type.startsWith("image/")) return; const img = await createImageBitmap(f).catch(() => null); if (!img) return; keep(); draw(img); };
  const toFiles = () => {
    const url = base.current!.toDataURL("image/png"), no = tooBigForFiles(url);
    if (no) { bus.emit("notify", { title: "Not saved to Files", body: no, kind: "error" }); return; }
    const vfs = useVFS.getState(), to = path && vfs.read(path) ? path : uniquePath(new Set(Object.keys(vfs.nodes)), "/pictures/painting.png");
    vfs.write(to, url, { appId: "paint", mime: "image/png" });
    setPath(to); notifySaved({ title: "Picture saved to Files", body: to });
  };
  const openShelf = async () => {
    if (shelf) { setShelf(null); return; }
    const files = Object.values(useVFS.getState().nodes).filter((n) => n.kind === "file" && !isTrashed(n.path) && isPicture(n.content)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200).map((n) => n.path);
    setShelf({ files, drawings: newest(await listDrawings().catch(() => [])) });
  };
  /** Another picture takes over the canvas. The one on it stays under Earlier pictures. */
  const turnTo = async (id: string | null) => {
    const k = keeper.current;
    if (!k) return;
    const img = await k.turnTo(id).catch(() => null);
    if (id && !img) { bus.emit("notify", { title: "That picture is no longer here", kind: "warn" }); return; }
    past.current = []; future.current = []; note(); setPath(null); setShelf(null); setTyping(null);
    const c = ctx(); c.fillStyle = "#ffffff"; c.fillRect(0, 0, W, H);
    if (img) c.drawImage(img, 0, 0);
  };
  const openFile = async (p: string) => {
    const img = new Image();
    img.src = useVFS.getState().read(p)?.content ?? "";
    try { await img.decode(); } catch { bus.emit("notify", { title: "That picture could not be opened", body: p, kind: "error" }); return; }
    await turnTo(null); draw(img);
    // Saving over the file is right only when all of it is on the canvas at its own size.
    if (img.width === W && img.height === H) setPath(p);
  };
  const letters = letterSize(size);
  const write = (text: string) => {
    setTyping(null);
    if (!typing || !text.trim()) return;
    keep();
    const c = ctx(); c.fillStyle = color; c.font = `${letters}px system-ui, sans-serif`; c.textBaseline = "middle"; c.fillText(text, typing.x, typing.y);
  };

  useKeys(win, (e) => { const t = TOOLS.find((x) => x[2].toLowerCase() === e.key.toLowerCase()); if (t) setTool(t[0]); else if (e.key === "[") setSize((s) => Math.max(1, s - 2)); else if (e.key === "]") setSize((s) => Math.min(80, s + 2)); });
  const undoKeys = (e: React.KeyboardEvent) => { if ((e.target as HTMLElement).matches("input[type=text]")) return; if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.stopPropagation(); if (e.shiftKey) step(future, past); else step(past, future); } };

  const stroke = useRef<{ x: number; y: number; sx: number; sy: number } | null>(null);
  const pos = (e: { clientX: number; clientY: number }) => { const r = base.current!.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H }; };
  const shape = (c: CanvasRenderingContext2D, a: { x: number; y: number }, b: { x: number; y: number }, even: boolean) => {
    let dx = b.x - a.x, dy = b.y - a.y;
    if (even) { if (tool === "line") { const l = Math.hypot(dx, dy), g = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4); dx = Math.cos(g) * l; dy = Math.sin(g) * l; } else { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = m * (Math.sign(dx) || 1); dy = m * (Math.sign(dy) || 1); } }
    c.strokeStyle = c.fillStyle = color; c.lineWidth = size; c.lineCap = c.lineJoin = "round"; c.beginPath();
    if (tool === "line") { c.moveTo(a.x, a.y); c.lineTo(a.x + dx, a.y + dy); } else if (tool === "rect") c.rect(a.x, a.y, dx, dy); else c.ellipse(a.x + dx / 2, a.y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, 7);
    if (solid && tool !== "line") c.fill(); else c.stroke();
  };
  const dab = (e: PointerEvent | React.PointerEvent) => {
    const s = stroke.current!, p = pos(e), c = ctx(), hard = e.pointerType === "pen" && e.pressure ? 0.35 + e.pressure * 1.3 : 1;
    if (tool === "spray") { c.fillStyle = color; for (let i = 0; i < 18; i++) { const a = Math.random() * 6.283, r = Math.sqrt(Math.random()) * (size * 1.6 + 6); c.fillRect(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, 1.6, 1.6); } }
    else { c.globalAlpha = tool === "marker" ? 0.28 : 1; c.strokeStyle = tool === "eraser" ? "#ffffff" : color; c.lineWidth = size * (tool === "eraser" ? 2.5 : tool === "marker" ? 3 : hard); c.lineCap = tool === "marker" ? "butt" : "round"; c.lineJoin = "round"; c.beginPath(); c.moveTo(s.x, s.y); c.lineTo(p.x + (tool === "marker" ? 0 : 0.01), p.y); c.stroke(); c.globalAlpha = 1; }
    s.x = p.x; s.y = p.y;
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button) return;
    e.currentTarget.focus({ preventScroll: true });
    const p = pos(e);
    if (tool === "pick") { const [r, g, b] = ctx().getImageData(p.x, p.y, 1, 1).data; setColor(toHex(r, g, b)); setTool("pen"); return; }
    if (tool === "text") return;
    keep();
    if (tool === "fill") { const img = ctx().getImageData(0, 0, W, H); if (floodFill(img.data, W, H, p.x, p.y, hexToRgba(color))) ctx().putImageData(img, 0, 0); else { past.current.pop(); note(); } return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    stroke.current = { ...p, sx: p.x, sy: p.y };
    if (!["line", "rect", "oval"].includes(tool)) dab(e);
  };
  const moveTo = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = stroke.current;
    if (!s) return;
    if (["line", "rect", "oval"].includes(tool)) { const c = over.current!.getContext("2d")!; c.clearRect(0, 0, W, H); shape(c, { x: s.sx, y: s.sy }, pos(e), e.shiftKey); return; }
    // Every point the hardware saw, not one per frame: fast curves stay curves.
    const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const x of all.length ? all : [e.nativeEvent]) dab(x);
  };
  const up = (e: React.PointerEvent<HTMLCanvasElement>) => { const s = stroke.current; stroke.current = null; if (s) keeper.current?.changed(); if (!s || !["line", "rect", "oval"].includes(tool)) return; over.current!.getContext("2d")!.clearRect(0, 0, W, H); shape(ctx(), { x: s.sx, y: s.sy }, pos(e), e.shiftKey); };

  return (
    <div className="flex h-full flex-col" onKeyDown={undoKeys} onPaste={(e) => void place([...e.clipboardData.files][0])} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); void place(e.dataTransfer.files[0]); }}>
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border)] px-2 py-1.5">
        {TOOLS.map(([id, name, k]) => <button key={id} className="os-btn !p-1.5" data-variant={tool === id ? "primary" : undefined} aria-label={name} aria-pressed={tool === id} title={`${name} (${k})`} onClick={() => setTool(id)}><svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={GLYPH[id]} /></svg></button>)}
        <label className="ml-1 flex items-center gap-1.5 text-[11px]">Size<input type="range" min={1} max={80} value={size} onChange={(e) => setSize(Number(e.target.value))} className="w-20" /><span className="w-5 tabular-nums">{size}</span></label>
        {(tool === "rect" || tool === "oval") && <label className="flex items-center gap-1 text-[11px]"><input type="checkbox" checked={solid} onChange={(e) => setSolid(e.target.checked)} /> Filled</label>}
        <div className="flex-1" />
        <button className="os-btn !py-1 text-[11px]" disabled={!can.undo} onClick={() => step(past, future)}>Undo</button>
        <button className="os-btn !py-1 text-[11px]" disabled={!can.redo} onClick={() => step(future, past)}>Redo</button>
        <button className="os-btn !py-1 text-[11px]" onClick={clear}>Clear</button>
        <button className="os-btn !py-1 text-[11px]" onClick={() => void turnTo(null)} title="Start a new picture. This one stays under Open, Earlier pictures">New</button>
        <button className="os-btn !py-1 text-[11px]" onClick={() => void openShelf()} aria-expanded={!!shelf}>Open</button>
        <button className="os-btn !py-1 text-[11px]" data-variant="primary" onClick={toFiles} title={path ? `Update ${path}` : "Save a copy in Files"}><Icon name="save" size={11} /> Save to Files</button>
        <button className="os-btn !py-1 text-[11px]" onClick={save}><Icon name="download" size={11} /> Download</button>
        <input ref={file} type="file" accept="image/*" className="hidden" aria-label="Picture to open" onChange={(e) => { void place(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border)] px-2 py-1.5" role="group" aria-label="Colours">
        {SWATCH.map((c) => <button key={c} className="h-6 w-6 rounded-md border border-[var(--border)]" style={{ background: c, outline: color === c ? "2px solid var(--accent)" : undefined, outlineOffset: 1 }} aria-label={`Colour ${c}`} aria-pressed={color === c} onClick={() => { setColor(c); if (tool === "eraser") setTool("pen"); }} />)}
        <input type="color" aria-label="Any colour" className="h-7 w-9 cursor-pointer bg-transparent" value={color} onChange={(e) => setColor(e.target.value)} />
      </div>
      {shelf && (
        <div className="max-h-52 shrink-0 overflow-y-auto border-b border-[var(--border)] px-2 py-2 text-[11.5px]" role="group" aria-label="Pictures to open">
          <button className="os-btn min-h-[28px] !py-1 text-[11px]" onClick={() => { setShelf(null); file.current?.click(); }}><Icon name="folder" size={11} /> Add one from this device</button>
          {shelf.files.length > 0 && <div className="os-label mb-1 mt-2">Files</div>}
          {shelf.files.map((p) => <button key={p} className="block min-h-[28px] w-full truncate rounded px-1.5 text-left hover:bg-[var(--hover)]" onClick={() => void openFile(p)}>{p}</button>)}
          {shelf.drawings.length > 0 && <div className="os-label mb-1 mt-2">Earlier pictures</div>}
          {shelf.drawings.map((d) => { const now = win.args?.drawing === d.id; return <button key={d.id} disabled={now} className="block min-h-[28px] w-full truncate rounded px-1.5 text-left hover:bg-[var(--hover)] disabled:opacity-60" onClick={() => void turnTo(d.id)}>{now ? "This picture" : `Changed ${relTime(d.at)}`}</button>; })}
          {!shelf.files.length && !shelf.drawings.length && <p className="mt-2 text-[var(--muted)]">No pictures saved here yet.</p>}
        </div>
      )}
      <div ref={wrap} className="grid min-h-0 flex-1 place-items-center overflow-hidden bg-black/25">
        <div className="relative shadow-xl" style={{ width: W * scale, height: H * scale }}>
          <canvas ref={base} width={W} height={H} tabIndex={0} aria-label="Painting" className="absolute inset-0 h-full w-full touch-none cursor-crosshair outline-none" onPointerDown={down} onPointerMove={moveTo} onPointerUp={up} onPointerCancel={up}
            onClick={(e) => { if (tool === "text") setTyping(pos(e)); }} />
          {/* Leaving the box is what puts the words on the picture, so Enter and Escape both leave it. */}
          {typing && <input
            key={`${typing.x},${typing.y}`} type="text" autoFocus aria-label="Text to add" maxLength={200}
            className="absolute bg-transparent p-0 leading-none outline outline-1 outline-dashed outline-[var(--accent)]"
            style={{ left: typing.x * scale, top: typing.y * scale, width: Math.max(40, (W - typing.x) * scale), transform: "translateY(-50%)", color, fontFamily: "system-ui, sans-serif", fontSize: letters * scale }}
            onKeyDown={(e) => { if (e.key !== "Enter" && e.key !== "Escape") return; e.preventDefault(); e.stopPropagation(); if (e.key === "Escape") e.currentTarget.value = ""; e.currentTarget.blur(); }}
            onBlur={(e) => write(e.currentTarget.value)}
          />}
          <canvas ref={over} width={W} height={H} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />
        </div>
      </div>
    </div>
  );
}
