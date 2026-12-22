/* How the wallpaper loop spends the main thread. PURE: the caller passes the clock.

   Measured 2026-12-22 on the production build, headless Chromium (software canvas), nobody
   touching the page: the default "mesh" wallpaper kept the main thread 68% busy on a 1280x800
   desktop and 100% busy on a phone-sized profile (CPU 4x slower), and a chat window took 125 ms to
   open instead of 30 ms with the animation off. The cost is pixels drawn per frame, times frames.
   Both are cut here: the soft kind is drawn at half the width and height (a quarter of the pixels,
   mean difference 0.7 of 255 from the full-size picture), and every kind draws about 20 frames a
   second, which is plenty for motion this slow. */

/** The least time between two drawn frames. A 60 Hz screen gets every third frame (20 a second),
 *  a 120 Hz screen every fifth (24 a second). */
export const FRAME_MS = 1000 / 24;
const SLACK_MS = 3;
const VSYNC_MS = 1000 / 60;
const MOST_STEPS = 6;

/** Canvas pixels per CSS pixel. The "mesh" is three soft gradients with no edge finer than dozens
 *  of pixels, so it needs a quarter of the pixels of a crisp kind. */
export function renderScale(kind: string, deviceRatio: number): number {
  if (kind === "mesh") return 0.5;
  return Math.min(deviceRatio || 1, 2);
}

/** Given the timestamp of the last drawn frame (-1 when none) and the one that just arrived:
 *  draw it or let it pass. `steps` is how many 60 Hz frames of motion have elapsed, for loops that
 *  move a fixed amount per frame (the particles), so slowing the loop does not slow them. */
export function pace(lastDrawn: number, now: number): { draw: boolean; steps: number } {
  if (lastDrawn < 0) return { draw: true, steps: 1 };
  const dt = now - lastDrawn;
  if (dt < FRAME_MS - SLACK_MS) return { draw: false, steps: 0 };
  return { draw: true, steps: Math.min(MOST_STEPS, Math.max(1, dt / VSYNC_MS)) };
}
