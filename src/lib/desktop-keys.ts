/* Whether a key press belongs to the desktop's selected icons.

   The icons listen on the window, so they hear every key typed anywhere. Without this
   rule, Backspace in a document (a contentEditable, not an input) deleted the desktop
   icon that had been used to open it.

   PURE: the target is only asked the two things below. */

export interface KeyTarget {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

/** Text fields, windows, dialogs, menus and anything else that has its own use for keys. */
const OWNERS = "input, textarea, select, button, a[href], iframe, [data-window-id], [role=dialog], [role=menu]";

export function desktopOwnsKey(target: KeyTarget | null | undefined): boolean {
  if (!target) return true;
  return !target.isContentEditable && !target.closest?.(OWNERS);
}

const WAYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The icon an arrow key leads to from `from`, or null when there is none that way. Icons can be
 *  anywhere, so it is the nearest one in that direction, and being out of line counts double. */
export function iconToward(icons: ReadonlyArray<{ id: string; x: number; y: number }>, from: string, key: string): string | null {
  const at = icons.findIndex((i) => i.id === from), way = WAYS[key];
  if (at === -1 || !way) return null;
  let best: string | null = null, least = Infinity;
  icons.forEach((icon, n) => {
    const dx = icon.x - icons[at].x, dy = icon.y - icons[at].y;
    // Icons on the very same spot follow one another, or the lower one could never be reached.
    const along = dx || dy ? dx * way[0] + dy * way[1] : (n - at) * (way[0] + way[1]) * 0.001;
    const cost = along + 2 * Math.abs(way[0] ? dy : dx);
    if (along > 0 && cost < least) { best = icon.id; least = cost; }
  });
  return best;
}
