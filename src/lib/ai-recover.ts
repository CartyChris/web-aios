/* What to do when a model does not answer: try again, ask the next one, or say so at once.

   PURE. Providers report trouble in words as often as in numbers, and by the time an error reaches
   ask() it is a sentence, so that is what is read here. When a sentence says nothing we know, the
   answer is "say so": a second try of a request that was wrong is a second wrong request. */

export interface BackupModel { provider: string; model: string }

/** busy: the same request may work in a moment. spent: no credit, or today's limit. key: refused
 *  for who asks. gone: no such model. other: the request itself, or something we do not know. */
export type Trouble = "busy" | "spent" | "key" | "gone" | "other";

const SPENT = /insufficient[_ ]quota|exceeded your current quota|credit balance|out of credits?|not enough credits?|billing|payment required|\b402\b|daily limit|per[- ]day/i;
const KEY = /\b401\b|\b403\b|unauthori[sz]ed|invalid (?:x-)?api[- _]?key|incorrect api key|no api key|api key (?:is )?(?:missing|required|not|expired)|authentication|permission[_ ]denied/i;
const GONE = /model[_ ]not[_ ]found|no such model|model .{0,80}(?:does not exist|not found|has been (?:retired|deprecated|removed)|is not available)|\b404\b|decommissioned|unknown model/i;
const BUSY = /\b(?:408|425|429|500|502|503|504|520|522|524|529)\b|overloaded|rate[_ -]?limit|too many requests|try again|temporar|unavailable|timed? ?out|timeout|failed to fetch|networkerror|load failed|network error|econnreset|socket hang up|no response stream|server had an error|internal(?: server)? error/i;
/** The budget is the person's own limit: another model is no way around it. */
const OURS = /^AI budget|Raise it in Settings/i;

export function troubleOf(message: string): Trouble {
  if (OURS.test(message)) return "other";
  return SPENT.test(message) ? "spent" : KEY.test(message) ? "key" : GONE.test(message) ? "gone" : BUSY.test(message) ? "busy" : "other";
}

/** How long to wait before each new try at the same model, in ms. */
export const WAITS = [900, 3200];

/** The wait before try number `tried` + 1, or null to stop trying this model. */
export function waitFor(t: Trouble, tried: number, waits: readonly number[] = WAITS): number | null {
  return t === "busy" ? waits[tried - 1] ?? null : null;
}

export const asksAnother = (t: Trouble): boolean => t !== "other";

const WHY: Record<Trouble, string> = {
  busy: "was too busy or out of reach", spent: "is out of credit or over its limit", key: "did not accept the key", gone: "no longer offers that model", other: "could not answer",
};
export const whyWords = (t: Trouble): string => WHY[t];

/** The backups that can be asked: each once, and never the model that just failed. */
export function backupsFor(list: unknown, own: BackupModel): BackupModel[] {
  const seen = new Set([`${own.provider} ${own.model}`]), out: BackupModel[] = [];
  for (const b of Array.isArray(list) ? list : []) {
    const provider = typeof b?.provider === "string" ? b.provider : "", model = typeof b?.model === "string" ? b.model.trim() : "";
    if (!provider || !model || seen.has(`${provider} ${model}`)) continue;
    seen.add(`${provider} ${model}`); out.push({ provider, model });
  }
  return out.slice(0, 4);
}
