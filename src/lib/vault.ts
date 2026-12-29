/* A memory in the Memory Vault, and reading saved ones back. PURE. The store is kernel/vault.ts. */

export interface Memory {
  id: string;
  text: string;
  kind: "note" | "fact" | "preference" | "reflection" | "event";
  tags: string[];
  ts: number;
  /** Reflections cite the entries they were distilled from. */
  sources?: string[];
  pinned?: boolean;
}

export const KINDS: Memory["kind"][] = ["note", "fact", "preference", "reflection", "event"];

export function readMemories(raw: unknown): Memory[] {
  if (!Array.isArray(raw)) return [];
  const texts = (x: unknown) => (Array.isArray(x) ? x.filter((t): t is string => typeof t === "string") : []);
  return raw.flatMap((m: Memory | null) => {
    if (!m || typeof m !== "object" || typeof m.id !== "string" || typeof m.text !== "string") return [];
    return [{ ...m, kind: KINDS.includes(m.kind) ? m.kind : "note", tags: texts(m.tags), ts: Number.isFinite(m.ts) ? m.ts : 0, ...(m.sources !== undefined && { sources: texts(m.sources) }) }];
  });
}
