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
