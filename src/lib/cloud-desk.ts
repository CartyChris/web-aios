/* One paid cloud browser per window, and never one that nobody can stop.

   Starting a session takes seconds and its id arrives only at the end. Pressing Enter twice in that
   time used to start two, and closing the window in that time left one running until it timed out:
   either way an id was lost and the credits went on. So a second address waits for the session being
   started, and a session that arrives after Stop or close is released on arrival.

   PURE: the requests are passed in. */

export interface CloudCalls<S> {
  create: (url: string) => Promise<S>;
  navigate: (session: S, url: string) => Promise<unknown>;
}

export interface CloudDesk<S> {
  open: () => void;
  /** Show `url`: in the running session, in the one being started, or in a new one. */
  go: (url: string, calls: CloudCalls<S>) => Promise<void>;
  /** Forget the session and hand it back to be released. One still starting is released when it arrives. */
  stop: () => S | null;
  /** The window is closing: stop, release, and start nothing more until open(). */
  close: () => void;
}

export function createCloudDesk<S>(release: (session: S) => void, changed: (session: S | null) => void): CloudDesk<S> {
  let session: S | null = null, starting: Promise<void> | null = null, wanted = "", turn = 0, closed = false;

  const start = async (url: string, calls: CloudCalls<S>, mine: number) => {
    try {
      const made = await calls.create(url);
      if (mine !== turn) { release(made); return; }
      session = made;
      changed(made);
      for (let at = url; wanted !== at && mine === turn;) { at = wanted; await calls.navigate(made, at); }
    } finally {
      if (mine === turn) starting = null;
    }
  };
  const stop = () => {
    const was = session;
    turn++;
    session = starting = null;
    if (was) changed(null);
    return was;
  };

  return {
    open: () => { closed = false; },
    go: async (url, calls) => {
      if (closed) return;
      wanted = url;
      if (starting) return starting;
      if (session) { await calls.navigate(session, url); return; }
      starting = start(url, calls, turn);
      return starting;
    },
    stop,
    close: () => { closed = true; const was = stop(); if (was) release(was); },
  };
}
