/** Linux in this tab: one virtual machine for the whole OS.
 *
 *  unkernel (MIT SDK, github.com/pithings/unkernel) is the real Linux 7.3 kernel
 *  compiled to WebAssembly, running an Alpine aarch64 userland. "Turn on Linux"
 *  boots it here; the Linux app is a window onto it and can be closed and opened
 *  again without stopping it. Its network is the person's own computer through
 *  the bridge's Wisp relay, so `apk add`, `git clone` and `curl` reach the real
 *  internet with no CORS. Its files persist in this browser (IndexedDB) unless
 *  started fresh.
 *
 *  The SDK (about 0.5 MB) and the kernel (13 MB) load only when Linux is turned on.
 */
import { create } from "zustand";
import { useBridge } from "./bridge";
import { bus } from "./bus";

export type LinuxStatus = "off" | "checking" | "unsupported" | "booting" | "on" | "stopping" | "error";

interface LinuxState {
  status: LinuxStatus;
  /** What is missing, or what went wrong, in words a person can act on. */
  problem: string | null;
  net: "none" | "bridge";
  persistent: boolean;
  bootMs: number | null;
  progress: string;
  cpus: number;
  set: (p: Partial<Omit<LinuxState, "set">>) => void;
}

export const useLinux = create<LinuxState>()((set) => ({
  status: "off", problem: null, net: "none", persistent: true, bootMs: null, progress: "", cpus: 1,
  set: (p) => set(p),
}));

/* The machine itself is not React state: a handle, its output listeners and a
   replay buffer so a window opened later sees the screen so far. */
type Vm = {
  onOutput(l: (b: Uint8Array) => void): () => void;
  write(d: string | Uint8Array): void;
  resize(c: number, r: number): void;
  stop(o?: { code?: number; reason?: string }): unknown;
  exec(file: string, args?: readonly string[], opts?: { input?: string }): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal?: string | null }>;
  exited: Promise<unknown>;
};
let vm: Vm | null = null;
const listeners = new Set<(b: Uint8Array) => void>();
let replay: Uint8Array[] = [];
let replayBytes = 0;
const REPLAY_MAX = 256 * 1024;
let size = { cols: 100, rows: 30 };

export const LINUX_KERNEL_URL = "/linux/unkernel.wasm";
export const LINUX_DISTRO_URL = "/linux/alpine.erofs";

function remember(b: Uint8Array) {
  replay.push(b); replayBytes += b.length;
  while (replayBytes > REPLAY_MAX && replay.length > 1) replayBytes -= replay.shift()!.length;
  for (const l of listeners) l(b);
}
const say = (text: string) => remember(new TextEncoder().encode(text));

/** The Wisp relay of the paired bridge, or null. The token is in the path: a browser
 *  WebSocket cannot send headers, and this URL never leaves this machine. */
export function bridgeWispUrl(): string | null {
  const { base, token, status } = useBridge.getState();
  if (!base || !token || status !== "online") return null;
  return `${base.replace(/^http/, "ws")}/wisp/${token}/`;
}

export async function turnOnLinux(opts: { fresh?: boolean } = {}): Promise<boolean> {
  const st = useLinux.getState();
  if (st.status === "on" || st.status === "booting" || st.status === "checking") return st.status === "on";
  st.set({ status: "checking", problem: null, progress: "Checking this browser..." });
  try {
    const uk = await import("unkernel");
    const support = await uk.checkSupport();
    if (!support.ok) {
      st.set({
        status: "unsupported",
        problem: `This browser cannot run it yet: ${support.problems.join("; ")}. It needs WebAssembly JSPI: Chrome or Edge 137+, Firefox 153+, Safari 27+ (iOS 27).`,
        progress: "",
      });
      return false;
    }
    await useBridge.getState().check().catch(() => false);
    const wisp = bridgeWispUrl();
    const persistent = !opts.fresh;
    st.set({ status: "booting", progress: "Starting the kernel...", net: wisp ? "bridge" : "none", persistent });
    replay = []; replayBytes = 0;
    say(`\x1b[1;33mWeb-AIOS Linux\x1b[0m  booting Linux 7.3 (unkernel) with Alpine 3.24${wisp ? ", internet through your computer" : ", no network (connect your computer in the Bridge app to get one)"}...\r\n`);
    const t0 = performance.now();
    // Cross-origin isolated (the /vm page): the kernel runs in a worker on several
    // CPUs. Anywhere else: one CPU on this thread, which needs no isolation.
    const fast = typeof crossOriginIsolated !== "undefined" && crossOriginIsolated;
    const cpus = fast ? Math.max(2, Math.min(4, navigator.hardwareConcurrency || 2)) : 1;
    st.set({ cpus });
    const handle = (await uk.createKernel({
      kernel: LINUX_KERNEL_URL,
      distro: LINUX_DISTRO_URL,
      cpus,
      ...(fast ? { worker: true } : {}),
      consoleSize: size,
      ...(persistent ? { disks: [{ kind: "data", template: "bundled" }] } : {}),
      ...(wisp ? { net: { kind: "net", backend: { kind: "wisp", servers: wisp } } } : {}),
      onProgress: (p: { stage?: string }) => { if (p?.stage) useLinux.getState().set({ progress: `${p.stage}...` }); },
      log: () => {},
    } as Parameters<typeof uk.createKernel>[0])) as unknown as Vm;
    vm = handle;
    handle.onOutput(remember);
    void handle.exited.then(() => {
      vm = null;
      say("\r\n\x1b[2m[Linux has stopped]\x1b[0m\r\n");
      useLinux.getState().set({ status: "off", progress: "" });
    });
    const ms = Math.round(performance.now() - t0);
    st.set({ status: "on", bootMs: ms, progress: "" });
    bus.emit("linux:on", { ms, net: wisp ? "bridge" : "none" });
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    st.set({ status: "error", problem: `Linux did not start: ${msg}`, progress: "" });
    say(`\r\n\x1b[31mLinux did not start: ${msg}\x1b[0m\r\n`);
    return false;
  }
}

export async function turnOffLinux() {
  const st = useLinux.getState();
  if (!vm) { st.set({ status: "off" }); return; }
  st.set({ status: "stopping" });
  // A clean shutdown flushes the data disk; stop() after a grace period if it hangs.
  try { vm.write("sync; poweroff -f\n"); } catch { /* already gone */ }
  const v = vm;
  setTimeout(() => { try { v?.stop({ reason: "turned off" }); } catch { /* gone */ } }, 4000);
}

export const linuxRunning = () => vm !== null;

/** Attach a terminal: replays the screen so far, then streams. Returns detach. */
export function attachLinux(onData: (b: Uint8Array) => void): () => void {
  for (const b of replay) onData(b);
  listeners.add(onData);
  return () => { listeners.delete(onData); };
}
export function writeLinux(d: string) { vm?.write(d); }

/** Run one shell command in the VM (booting it first if needed) and collect its output.
 *  Used by AIOS Chat's linux_exec tool: a real sandbox for the assistant, in this tab. */
export async function execLinux(command: string, timeoutMs = 60_000): Promise<{ stdout: string; stderr: string; exitCode: number | null; timedOut: boolean }> {
  if (!vm && !(await turnOnLinux())) throw new Error(useLinux.getState().problem ?? "Linux could not start in this browser.");
  const v = vm;
  if (!v) throw new Error("Linux is not running.");
  let timer = 0;
  const timeout = new Promise<null>((res) => { timer = window.setTimeout(() => res(null), timeoutMs); });
  const r = await Promise.race([v.exec("sh", ["-c", command]), timeout]);
  clearTimeout(timer);
  if (!r) return { stdout: "", stderr: `Still running after ${Math.round(timeoutMs / 1000)} s; it was left running in the Linux window.`, exitCode: null, timedOut: true };
  return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode, timedOut: false };
}
export function resizeLinux(cols: number, rows: number) {
  size = { cols, rows };
  try { vm?.resize(cols, rows); } catch { /* not booted yet */ }
}
