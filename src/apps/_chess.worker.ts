/* The chess opponent, off the main thread so the desktop never waits for it. */
import { fromFen, think } from "@/lib/games/chess";

self.onmessage = (e: MessageEvent<{ id: number; fen: string; depth: number; nodes: number; noise: number; seen: string[] }>) => {
  const { id, fen, ...opts } = e.data;
  self.postMessage({ id, ...think(fromFen(fen), { ...opts, rand: Math.random }) });
};
