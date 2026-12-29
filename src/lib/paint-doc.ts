/* Which picture a Paint window shows, and what may go into Files. PURE. */

export interface DrawingMeta { id: string; at: number }

/** Pictures kept on this device besides the ones saved on purpose. */
export const MAX_DRAWINGS = 20;

/** The picture a window opens with: its own after a reload; for a new window the last one worked
 *  on, unless another Paint window is open, when a second window means a second picture. */
export function pickDrawing(saved: readonly DrawingMeta[], own: string | undefined, others: number): string | null {
  if (own) return saved.some((d) => d.id === own) ? own : null;
  return others ? null : newest(saved)[0]?.id ?? null;
}
export const newest = <T extends DrawingMeta>(saved: readonly T[]): T[] => [...saved].sort((a, b) => b.at - a.at);
/** What to drop to stay within the limit: the oldest, never one that is open. */
export const surplus = (saved: readonly DrawingMeta[], open: ReadonlySet<string>): string[] =>
  newest(saved).slice(MAX_DRAWINGS).map((d) => d.id).filter((id) => !open.has(id));

/** Files share about 5 MB with everything else saved in the browser, and one picture must not
 *  take it all: past that nothing saves, notes included. */
export const MAX_FILE_CHARS = 1_500_000;
export const tooBigForFiles = (dataUrl: string): string | null =>
  dataUrl.length <= MAX_FILE_CHARS ? null : `This picture is ${(dataUrl.length / 1_000_000).toFixed(1)} MB, and Files keeps pictures up to ${MAX_FILE_CHARS / 1_000_000} MB. Use Download instead.`;

/** Pixels only: an SVG can hold anything, and a web address would have to be fetched. */
export const isPicture = (content: string): boolean => /^data:image\/(png|jpe?g|gif|webp)[;,]/i.test(content.slice(0, 40));
/** Letters for the Text tool: the size slider runs from 1 to 80 and a 1 pixel letter is no use. */
export const letterSize = (size: number): number => 12 + size * 2;
