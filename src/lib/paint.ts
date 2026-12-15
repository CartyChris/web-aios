/* Paint's one algorithm worth testing: the bucket. PURE, on raw RGBA pixels. */

/** Fill the connected area of one colour. Returns how many pixels changed. A scanline fill:
 *  it walks whole rows, so a full canvas takes thousands of steps, not millions of pushes. */
export function floodFill(px: Uint8ClampedArray, w: number, h: number, x: number, y: number, rgba: readonly [number, number, number, number], tolerance = 24): number {
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= w || y >= h) return 0;
  const at = (y * w + x) * 4, [r, g, b, a] = [px[at], px[at + 1], px[at + 2], px[at + 3]];
  if (r === rgba[0] && g === rgba[1] && b === rgba[2] && a === rgba[3]) return 0;
  const seen = new Uint8Array(w * h);
  const same = (i: number) => !seen[i] && Math.abs(px[i * 4] - r) <= tolerance && Math.abs(px[i * 4 + 1] - g) <= tolerance && Math.abs(px[i * 4 + 2] - b) <= tolerance && Math.abs(px[i * 4 + 3] - a) <= tolerance;
  const todo = [x, y];
  let n = 0;
  while (todo.length) {
    const cy = todo.pop()!, row = cy * w;
    let l = todo.pop()!;
    if (!same(row + l)) continue;
    while (l > 0 && same(row + l - 1)) l--;
    let up = false, down = false;
    for (let c = l; c < w && same(row + c); c++) {
      const i = row + c, p = i * 4;
      seen[i] = 1; n++;
      px[p] = rgba[0]; px[p + 1] = rgba[1]; px[p + 2] = rgba[2]; px[p + 3] = rgba[3];
      if (cy > 0) { const s = same(i - w); if (s && !up) todo.push(c, cy - 1); up = s; }
      if (cy < h - 1) { const s = same(i + w); if (s && !down) todo.push(c, cy + 1); down = s; }
    }
  }
  return n;
}
export const hexToRgba = (hex: string): [number, number, number, number] => [parseInt(hex.slice(1, 3), 16) || 0, parseInt(hex.slice(3, 5), 16) || 0, parseInt(hex.slice(5, 7), 16) || 0, 255];
export const toHex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
