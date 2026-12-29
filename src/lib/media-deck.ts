/* Media Deck's bookkeeping when files are attached. PURE. */

export interface DeckTrack { id: string; name: string; type: string; size: number }

/** Name and size, so the same file attached again after a reload is the track the deck remembers. */
export const trackId = (name: string, size: number) => `tr_${name}_${size}`.replace(/\W/g, "_");

/** The attached files this deck does not list yet. What other decks hold does not matter. */
export function newTracks(files: ReadonlyArray<{ name: string; type: string; size: number }>, inDeck: readonly string[]): DeckTrack[] {
  const seen = new Set(inDeck);
  return files.map((f) => ({ id: trackId(f.name, f.size), name: f.name, type: f.type, size: f.size })).filter((t) => !seen.has(t.id) && !!seen.add(t.id));
}

/** Put new object URLs beside the ones in use. Only a URL that was replaced may be revoked, and
 *  not the one that is playing: revoking it would stop the music, so its new twin goes instead. */
export function mergeUrls(now: Readonly<Record<string, string>>, added: Readonly<Record<string, string>>, playing: string | null): { urls: Record<string, string>; revoke: string[] } {
  const urls = { ...now }, revoke: string[] = [];
  for (const [id, url] of Object.entries(added)) {
    if (urls[id] && id === playing) { revoke.push(url); continue; }
    if (urls[id]) revoke.push(urls[id]);
    urls[id] = url;
  }
  return { urls, revoke };
}
