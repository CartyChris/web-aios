/* Reads a ui_window call: which action, with which numbers, or why not. PURE. */

const ZONES = ["left", "right", "top", "bottom", "tl", "tr", "bl", "br", "max", "center"];
const NEEDS_WINDOW = ["move", "resize", "snap", "maximize", "minimize", "restore", "focus", "workspace"];
export const WINDOW_ACTIONS = [...NEEDS_WINDOW, "switch_workspace", "tile", "cascade", "minimize_all"];

export type WindowCommand =
  | { ok: true; do: "move"; x: number; y: number }
  | { ok: true; do: "resize"; w: number; h: number }
  | { ok: true; do: "snap"; zone: string }
  | { ok: true; do: "workspace" | "switch_workspace"; number: number }
  | { ok: true; do: "maximize" | "minimize" | "restore" | "focus" | "tile" | "cascade" | "minimize_all" }
  | { ok: false; reason: string };

export function layoutCommand(args: Record<string, unknown>, hasWindow: boolean, workspaces: number): WindowCommand {
  const num = (k: string) => { const v = typeof args[k] === "string" ? Number(args[k]) : args[k]; return typeof v === "number" && Number.isFinite(v) ? v : null; };
  const action = String(args.action ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!WINDOW_ACTIONS.includes(action)) return { ok: false, reason: `Unknown action "${action}". Use: ${WINDOW_ACTIONS.join(", ")}.` };
  if (NEEDS_WINDOW.includes(action) && !hasWindow) return { ok: false, reason: "No such window, or none is focused. Call list_windows." };
  if (action === "move") { const x = num("x"), y = num("y"); return x === null || y === null ? { ok: false, reason: "move needs x and y." } : { ok: true, do: action, x, y }; }
  if (action === "resize") { const w = num("w"), h = num("h"); return w === null || h === null || w < 200 || h < 120 ? { ok: false, reason: "resize needs w (200 or more) and h (120 or more)." } : { ok: true, do: action, w, h }; }
  if (action === "snap") { const zone = String(args.zone ?? ""); return ZONES.includes(zone) ? { ok: true, do: action, zone } : { ok: false, reason: `zone is one of ${ZONES.join(", ")}.` }; }
  if (action === "workspace" || action === "switch_workspace") { const n = num("number"); return n === null || !Number.isInteger(n) || n < 1 || n > workspaces ? { ok: false, reason: `number is 1 to ${workspaces}.` } : { ok: true, do: action, number: n }; }
  return { ok: true, do: action as "maximize" | "minimize" | "restore" | "focus" | "tile" | "cascade" | "minimize_all" };
}
