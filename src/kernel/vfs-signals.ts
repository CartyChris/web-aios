"use client";

import { bus } from "./bus";
import { useVFS } from "./vfs";

/** The VFS does not publish writes, so nothing would ever reach a file
 *  trigger. Wrapping the store's write is how the signal gets onto the bus
 *  without every caller having to remember to emit one. */
export function instrumentVfs() {
  const store = useVFS.getState();
  const original = store.write;
  if ((original as { __instrumented?: boolean }).__instrumented) return;

  const wrapped = ((path: string, content: string, meta?: Parameters<typeof original>[2]) => {
    const node = original(path, content, meta);
    // Harness receipts are themselves VFS writes. A file trigger watching
    // /harness would fire on its own trace and never stop.
    if (!path.startsWith("/harness/")) bus.emit("vfs:write", { path, appId: meta?.appId, ...(meta?.provenance && { by: meta.provenance.by }) });
    return node;
  }) as typeof original;
  (wrapped as { __instrumented?: boolean }).__instrumented = true;

  useVFS.setState({ write: wrapped });
}
