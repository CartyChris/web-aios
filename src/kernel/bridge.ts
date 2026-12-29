/** The connection to the person's own computer, shared by every app.
 *
 *  One pairing (base URL + token) lives here; the Bridge app, the Agent Console,
 *  the Linux network, the Browser's "through my computer" mode, desktop sync and
 *  the Ollama / LM Studio providers all go through bridgeFetch(). The token stays
 *  in this browser's storage and is sent only to 127.0.0.1.
 */
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { followTabs } from "./follow-tabs";
import { useSettings } from "./settings";
import { bus } from "./bus";
import { parsePairingHash, pairingStep, stripPairing, normaliseBridgeBase, bridgeRouteFor, rewriteThroughBridge, type Pairing } from "@/lib/bridge-link";

export interface BridgeAgent { id: string; name: string }
export interface BridgeInfo {
  version?: string;
  root?: string;
  allow?: string[];
  clis?: string[];
  agents?: BridgeAgent[];
  pty?: "python3" | "script" | null;
  shell?: string;
  platform?: string;
  lan?: boolean;
  features?: string[];
}
export type BridgeStatus = "unpaired" | "checking" | "online" | "offline" | "stale-token";

interface BridgeState {
  base: string;
  token: string;
  info: BridgeInfo | null;
  status: BridgeStatus;
  /** Why the last check failed, in words a person can act on. */
  problem: string | null;
  pair: (base: string, token: string) => Promise<boolean>;
  forget: () => void;
  check: () => Promise<boolean>;
  /** Looks for a bridge on the usual ports (no token needed). */
  scan: () => Promise<string | null>;
}

export const BRIDGE_PORTS = [8787, 8788, 8789, 8790, 8791];
/** The newest daemon this page knows; an older one is told to update. */
export const BRIDGE_VERSION = "2.2.0";

const httpsPage = () => typeof location !== "undefined" && location.protocol === "https:";
const unreachable = () =>
  httpsPage()
    ? "Nothing answered. Start the bridge on this computer (Bridge app, Install). If it is running, allow this site to reach local devices when the browser asks; Safari may refuse http://127.0.0.1 from an https page, so use Chrome, Edge or Firefox for the bridge."
    : "Nothing answered. Start the bridge on this computer (Bridge app, Install).";

/** Asks a bridge whether it is there and takes this token. Changes nothing. */
async function probe(base: string, token: string): Promise<Partial<Pick<BridgeState, "info">> & Pick<BridgeState, "status" | "problem">> {
  try {
    // Without the right token /health gives the version alone, and before 2.2 it was open to
    // all: only a route that needs the token proves it.
    const ask = { headers: { "x-aurora-token": token }, signal: AbortSignal.timeout(5000) };
    const info = (await (await fetch(`${base}/health`, ask)).json()) as BridgeInfo;
    const r = await fetch(`${base}/pty`, ask);
    if (r.status === 401) return { info, status: "stale-token", problem: "The bridge was restarted, so the old token no longer works. Click the pairing link it printed, or paste the new token." };
    const v = info.version ?? "1.0";
    const problem = v.startsWith("1.") ? "This bridge is older than 2.0. Download the new one on the Daemon tab for terminals, Linux networking and sync."
      : v.localeCompare(BRIDGE_VERSION, undefined, { numeric: true }) < 0 ? `This bridge is ${v}. It keeps working, but syncing pictures, PDFs and other binary files needs ${BRIDGE_VERSION}, which also guards your local network better. Download it on the Daemon tab and start it again.`
      : null;
    return { info, status: "online", problem };
  } catch {
    return { status: "offline", problem: unreachable() };
  }
}

export const useBridge = create<BridgeState>()(
  persist(
    (set, get) => ({
      base: "",
      token: "",
      info: null,
      status: "unpaired",
      problem: null,

      pair: async (rawBase, token) => {
        const base = normaliseBridgeBase(rawBase);
        if (!base) { set({ problem: "That is not a bridge address on this computer (http://127.0.0.1:port)." }); return false; }
        set({ base, token: token.trim(), status: "checking", problem: null });
        // The Bridge provider (Claude Code / Codex as a model) uses the same pairing.
        const s = useSettings.getState();
        s.set("ai", { ...s.ai, keys: { ...s.ai.keys, bridge: token.trim() }, baseUrls: { ...s.ai.baseUrls, bridge: base } });
        const ok = await get().check();
        if (ok) bus.emit("notify", { title: "Your computer is connected", body: `Bridge ${get().info?.version ?? ""} at ${base}`, kind: "success" });
        return ok;
      },

      forget: () => set({ base: "", token: "", info: null, status: "unpaired", problem: null }),

      check: async () => {
        const { base, token } = get();
        if (!base || !token) { set({ status: "unpaired" }); return false; }
        set({ status: get().status === "online" ? "online" : "checking" });
        const found = await probe(base, token);
        set(found);
        return found.status === "online";
      },

      scan: async () => {
        for (const port of BRIDGE_PORTS) {
          const base = `http://127.0.0.1:${port}`;
          try {
            const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(900) });
            if (r.ok) return base;
          } catch { /* nothing on this port */ }
        }
        return null;
      },
    }),
    {
      name: "webaios.bridge.v1",
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ base: s.base, token: s.token }),
      // Stored data is untrusted: only a local http base and a sane token survive.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<BridgeState>;
        const base = typeof p.base === "string" ? normaliseBridgeBase(p.base) : null;
        const token = typeof p.token === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(p.token) ? p.token : "";
        return { ...current, base: base ?? "", token: base ? token : "" };
      },
    },
  ),
);
followTabs(useBridge);

export class BridgeError extends Error {}

/** fetch() on the paired bridge with the token. Throws a BridgeError that says what to do. */
export async function bridgeFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { base, token, status } = useBridge.getState();
  if (!base || !token) throw new BridgeError("Connect your computer first: open the Bridge app and follow Install.");
  const headers = new Headers(init.headers);
  headers.set("x-aurora-token", token);
  let r: Response;
  try {
    r = await fetch(`${base}${path}`, { ...init, headers });
  } catch {
    void useBridge.getState().check();
    throw new BridgeError(status === "online" ? "The bridge stopped answering. Is its terminal window still open?" : unreachable());
  }
  if (r.status === 401) { void useBridge.getState().check(); throw new BridgeError("The bridge was restarted; pair again with the link it printed."); }
  return r;
}

export const bridgeReady = () => {
  const s = useBridge.getState();
  return Boolean(s.base && s.token && s.status === "online");
};

/** A fetch for the Ollama / LM Studio providers that goes through the bridge when one is
 *  paired and the provider still points at its stock local address; else plain fetch. */
export function localModelFetch(providerId: string, baseUrl: string): ((url: string, init: RequestInit) => Promise<Response>) | undefined {
  const prefix = bridgeRouteFor(providerId, baseUrl);
  const { base, token, status } = useBridge.getState();
  // A bridge that is known to be stopped must not take the models down with it.
  if (!prefix || !base || !token || status === "offline" || status === "stale-token") return undefined;
  return async (url, init) => {
    const headers = new Headers(init.headers);
    headers.set("x-aurora-token", token);
    try {
      const r = await fetch(rewriteThroughBridge(url, base, prefix), { ...init, headers });
      if (r.status !== 401) return r;
    } catch (e) {
      if (init.signal?.aborted) throw e;
    }
    // It stopped, or was restarted with a new token, since the last check.
    void useBridge.getState().check();
    return fetch(url, init);
  };
}

/** Reads a pairing link (#bridge=...&token=...) once at startup and clears it from the URL. */
let pairingInstalled = false;
function takePairingFromHash(): boolean {
  const p = parsePairingHash(location.hash);
  if (!p) return false;
  history.replaceState(null, "", location.pathname + location.search + stripPairing(location.hash));
  void followPairingLink(p);
  return true;
}
async function followPairingLink(p: Pairing) {
  const { base, token, check, pair } = useBridge.getState();
  const step = pairingStep({ base, token }, p);
  if (step !== "pair") {
    const found = await probe(p.base, p.token);
    if (found.status !== "online") {
      bus.emit("notify", { title: "That pairing link did not work", body: `No bridge at ${p.base} accepted it. Your saved connection to ${base} was kept.`, kind: "error" });
      void check();
      return;
    }
    if (step === "ask" && !window.confirm(`Connect to the bridge at ${p.base}${found.info?.root ? ` (folder ${found.info.root})` : ""} instead of the one at ${base}? Only continue if you started it yourself: terminals, sync and local models will use it.`)) { void check(); return; }
  }
  await pair(p.base, p.token);
}
export function installBridgePairing() {
  if (pairingInstalled || typeof window === "undefined") return;
  pairingInstalled = true;
  // The link can also arrive in a tab that already has the OS open: only the hash
  // changes then, and nothing reloads.
  window.addEventListener("hashchange", () => { takePairingFromHash(); });
  if (takePairingFromHash()) return;
  // Already paired: find out whether it is up, quietly.
  if (useBridge.getState().token) void useBridge.getState().check();
}
