# Lessons: what to do, what not to do

One page of hard-won rules for anyone (person or agent) changing Web-AIOS. Each one cost a
session to learn. The long versions live in `docs/HANDOFF-MESSAGE.md` §2 to §5 and in
`docs/HANDOFF-2026-09-20.md` ("Traps" in each section); this page is the index.

## Phones and the installed iPhone app (measured 2026-09-28, iOS 27 simulator, iPhone Air)

- **Do** keep the opaque status bar (`apple-mobile-web-app-status-bar-style` = `default`, setting
  "Standard"). With it the page starts below the status bar and fills to the bottom edge.
- **Don't** default to `black-translucent`. On iOS 26 and later it leaves the bottom band (68px
  on an iPhone Air) outside what any page can draw, and puts the top 68px under a status bar
  that swallows taps.
- **Don't** try to stretch over that band (100lvh, `innerHeight + inset`, fixed `bottom:0`).
  Measured: nothing is drawn below the reported height, so a stretched root only hides the
  dock. Only the page's background colour shows there.
- **Don't** use `black` either: never measured, and documented as black symbols on a black bar.
- **Remember** iOS reads the status-bar style once, when the app is added to the Home Screen.
  Changing the meta later does nothing until the icon is removed and added again. An installed
  app keeps its own storage, so point people at Settings > Storage > Download full backup
  first (and Restore from backup afterwards).
- **Do** keep every control out of `env(safe-area-inset-*)`. Use the `--sa-t/r/b/l` and
  `--os-top` variables in `globals.css` for CSS, and `safeArea()` (kernel/viewport.ts) or
  `useViewport().safe*` for pixel layout (`wm.workArea`).
- **Don't** hide a feature behind `lg:` or `md:` on the assumption that phones don't need it.
  The main-model chip was `hidden lg:inline-flex`, so no phone could change the model from
  the top bar. Show a compact form instead.
- **Don't** trust Tailwind's `hidden` against a component class that sets `display`
  (`.os-chip`); the component class wins. Hide with an attribute selector
  (`[data-narrow-hide]`) or don't render.
- **Remember** the global `* { min-width: 0 }` lets flex items squash into each other. A row of
  controls needs `flex-shrink: 0` on its items (see `[data-topbar] > *`).
- **Remember** a `text-[..]` class on a button, input or select does nothing: the unlayered `font: inherit` rule
  in `globals.css` beats it. Use the `!text-[..]` form when a size matters.
- **Don't** autofocus a text field in a dialog on a touch screen: the keyboard covers half the
  dialog. Gate it on `useViewport().touch`.
- **Don't** put lists over glass: a dialog with a list gets `--panel-solid`.

## How to test the iPhone app for real

- **Do** use the iPhone Air simulator (`xcrun simctl list devices`) and install from Safari:
  Share, View More, Add to Home Screen. Serve the build on the Mac's LAN address (`ipconfig
  getifaddr en0`) or `localhost`. A LAN address changes when the network does, which strands
  the installed copy on a white screen.
- **Do** measure with a probe page before believing any article: a page that reports
  `innerHeight`, `100dvh/lvh/svh`, the insets and tap positions to a local receiver, and paints
  a ruler. The 2026-09-28 probe settled in ten minutes what three write-ups disagreed on.
- **Remember** simulator screenshots lag the screen by a second or two. Wait, take two, and only
  then tap by coordinate.

## The bridge, Linux and terminals (learned 2026-12-14)

- **Do** edit the daemon in `public/web-aios-bridge.mjs` only, then run
  `node scripts/gen-bridge.mjs`. The app and tests use the generated
  `src/lib/bridge-daemon-source.ts`, and the gate fails if the two differ.
- **Don't** put the token in a query string or anywhere but the #fragment of the pairing
  link, the `x-aurora-token` header, and the Wisp path (a browser WebSocket cannot send
  headers). Pairing must also run on `hashchange`: a link opened in a tab that already has
  the OS does not reload it.
- **Do** keep the proxy and the relay refusing private and loopback addresses by default.
  Resolve once, check every address, then connect with those exact addresses (a pinned
  lookup). `localhost` resolving to ::1 first broke a Wisp stream until the daemon tried
  each address.
- **Remember** a WebSocket client that offers a subprotocol must get one back or browsers
  drop the connection. Echo it, then send CONTINUE first to keep a Wisp v2 client on v1.
- **Don't** auto-start anything heavy from a restored window. Windows come back with the
  desktop, and the Linux window used to fetch a 13 MB kernel on every visit.
- **Do** cross-origin isolate one page only (`/vm`). The desktop embeds third-party frames
  that COEP would block; leave `/vm` with a full page load, never client navigation.
- **Don't** statically import `unkernel` or `@xterm/*` from anything the shell loads. The
  startup-graph test enforces it.
- **Remember** xterm.js draws on a canvas, so DOM text checks see nothing. Read the screen
  with a screenshot, or check the backend's bytes.
- **Do** run the bridge tests, `npm test` and `next start` outside a sandboxed shell if it
  forbids binding local ports ("No free port in ..." is the symptom). Every time, say so.
- **Remember** `vercel.json` has its own `buildCommand`. It must stay `npm run build`, or
  the `prebuild` hook (which copies the Linux kernel) never runs on Vercel.
- **Remember** iCloud offloads root files too (package.json, next.config.ts, .git/index).
  Rehydrate the whole repo, not just src/, before tools run.

## Your own model file (GGUF), added 2026-12-15

- **Don't** put `accept=".gguf"` on the file input. iOS greys out files whose type it does not know.
  Check the first four bytes (`GGUF`) instead (`readGgufHeader`).
- **Don't** import `@wllama/wllama` statically. It loads only when a model is imported or used
  (`src/kernel/gguf-engine.ts`); the startup-graph test enforces it. The two wasm builds (11 and 18 MB)
  are copied to `public/wllama/` at build time and are not in git; the service worker serves them cache-first.
- **Remember** the page is not cross-origin isolated, so the engine runs on one thread. Keep advice to
  small Q4 models (about 1 GB on a phone: `memoryAdvice`); WebAssembly memory is 4 GB at most.
- **Remember** "Erase all local data" must also remove the OPFS `cache` folder, where the model files live.
- **Never** download or run a model to test this (standing rule). The code path with a real model is not verified.

## Verifying anything

- **Do** give every stage a check that can fail, and prove each new test fails against the old
  behaviour (plant the regression, watch it fail, restore it).
- **Do** run a production build (`next build` + `next start -p 3190`), restart the server by
  port (`lsof -ti tcp:3190 | xargs kill`), and check its start time. Dev mode and stale servers
  have both lied before.
- **Do** count before you write a number into a commit or doc. A commit said 82 resources;
  the catalogue had 78.
- **Don't** report unverified things as done. Say what was not verified (a real device, real
  Office, real CLIs, a real model).
- **Remember** browser-pane quirks: `type` fires no keydown, `Cmd+K` is taken by the pane,
  WebGL reads back blank, and big return values flood the context (post them to a local
  receiver instead).

## Code

- **Do** keep `src/lib/**` pure (no `@/`, no DOM, no clock or randomness) and add each new
  module to `tsconfig.test.json`.
- **Do** treat everything read back from storage, files, backups or models as untrusted and
  validate it (`parse*`, persist `merge`, `readBackup`).
- **Don't** break the React Compiler rules: no refs or impure calls in render, and no
  synchronous `setState` in effects. `useSyncExternalStore` suits browser state.
- **Remember** a `*/` inside a JSDoc comment ends the comment.
- **Remember** windows have `role=dialog`. A key guard that ignores keys while a dialog is open must
  look for `[role=dialog]:not([data-window-id])`, or no app ever gets a key.
- **Do** keep treating a password field as secret after it is revealed: its type changes to text.
- **Remember** a sandboxed frame without `allow-same-origin` throws on `localStorage`. Run HTML apps
  through `hostFrame` (`src/kernel/frames.ts`), and never add `allow-same-origin`: that hands them
  the saved API keys.
- **Don't** edit `public/ported/*.html`; edit `scripts/port-html.py` and run it.
- **Remember** on the phone shell `__aios.open` does nothing visible; emit `app:open` on the bus.

## Process

- **Don't** push to `main` unless asked: it deploys production (web-aios.vercel.app). After a
  push, ask Chris to check the live site; don't poll it.
- **Never** run a local model server or download a local model, and never read or print API keys.
- **Do** rematerialize the repo from iCloud before tools run (HANDOFF-MESSAGE §1a). A "file not
  found" from `tsc` on a file that exists is usually iCloud, so run it again.
- **Do** make subagent work durable (notes files as they go), and only spawn agents when asked.
- **No** emoji anywhere. Commit messages are prose, via `git commit -F`.

## Server routes (2026-12-24)

- DO send relayed third-party bytes with an inert type, a sandbox CSP and nosniff (src/lib/relay-guard.ts). Serving them as HTML on our origin lets one link read every saved key.
- DO start every POST route that relays or spends a key with refusePost, and have app callers send application/json.
- DO start every API handler with limited() (src/lib/rate-limit.ts); tests/rate-limit.test.mjs fails if a route file lacks it. Limits per address per minute: 600 web page files, 240 reads, 120 AI and cloud browser calls. Counts are per server instance, so approximate.
- DO fetch a caller-chosen URL with assertPublic and then pinnedFetch, never global fetch: a second DNS lookup is a rebinding hole.
- DO cap relayed bodies while streaming (readCapped); DON'T run lazy open-to-close regexes over a stranger's HTML (use src/lib/html-scan.ts).

## Saved data (2026-12-24)

- DO merge with what is on disk before writing a whole-state store, with tombstones for deletes; two tabs otherwise erase each other's files.
- DO treat "saved" as unproven until flushStorage() succeeds; never reload over a failed write.
- DO import @/kernel/wipe on any new page that saves, so an erase in one tab is not undone by another.

## Agents and pages (2026-12-24)

- DO test web_open with the Browser closed and open. A new window loads its start page only while freshly created (openRequest).
- DO read a page's main region before clipping it, and say the HTTP status or bot check first.
- DO check YouTube list pages against real HTML: a 200 with only footer links looks like success.
- DO gate new web addresses after an agent has read private data: a read-only web tool can still send data out.

## Testing and look (2026-12-20 to 2026-12-24)

- DO write theme tokens in a layout effect, take light or dark from theme.dark, and use --os-warn/--os-ok/--os-danger for text.
- DO use px, not min-h-7, for pointer minimums: the root font is 14px.
- DO run the app sweeper after a merge (agent-work/web-aios-r2/sweep-scripts, sweep.mjs then sweep-diff.mjs) and hide window.LanguageModel in headless runs.
- DON'T trust timings while this Mac can sleep or is loaded: run long checks under caffeinate -i and compare A/B.
- KNOW that GGUF settings have only been proven with a fake engine; no real model has been loaded.

## Safari, stylesheets and two tabs (2026-12-25)

- DO run the sweeper in WebKit as well (agent-work/web-aios-r2/sweep-webkit, bin/pw-webkit.mjs). It found 18 to 22px dropdowns that Chromium showed at 40px.
- DON'T put a reset such as `* { min-width: 0 }` outside a layer: unlayered rules beat every Tailwind utility, silently.
- DO measure the element after a size fix. Two earlier min-width fixes had no effect and only the class name was checked.
- DO run bin/served-ok.sh before a sweep. An old server on the port serves pages with no stylesheet, and every app then looks broken.
- DO call followTabs(useX) right after creating a saved store, or list it with a reason in tests/follow-tabs.test.mjs. Name per-tab fields in `own`, and pass `held` for anything still streaming.
- DON'T use a bare store.persist.rehydrate() to follow another tab: batched stores read back their own waiting save.

## Approvals and private data (2026-12-29)

- DO ask about exactly what will run. `validateToolCall` cleans the arguments once, and the question and the tool use that same object. An address given as a list used to run unasked.
- DO pass question text through `visibleText()`, and say how much of a long value is not shown. A hidden character or a cut-off tail can hide the harmful part.
- DO send every agent from outside AIOS Chat through `runToolFor` (src/kernel/operator-run.ts). It holds the grant, Stop, the cutting of secrets and the private-data gate. Never read a store directly in a tool.
- DO treat a new tool's result as private. `PUBLIC_RESULT` in src/lib/private-gate.ts is the short list of exceptions, and a tool that sends text to an address belongs in `targetsOf`.
- KNOW what asks after private data was read: an address or a search that neither the person nor an earlier result gave. An address copied whole from the person's own file stays free.
- KNOW the gaps: an address typed key by key with `ui_key`, and private words the person searches themselves in the Browser app.

## Strangers' HTML and redirects (2026-12-29)

- DON'T look for `<head>` to inject a script or a policy into untrusted HTML. The search matches `<header>` and a `<head>` in a comment, and a script before the head runs first. Put it first in the document instead (`injectHost`, `appSrcDoc`).
- DO drop sign-in headers when a redirect leads to another origin. The bridge follows redirects itself, so it must do this itself: authorization, cookies, and anything named key, token or secret.
- DO connect to the address that was checked. A second lookup can give another answer.
- DO move files as bytes and compare hashes. Folder sync read pictures as text and wrote the damage back. Stop before writing when a listing was cut short: a missing file is not a deleted one.

## Browser checks and CI (2026-12-29)

- KNOW that CI now runs the real app. The old webpack.yml ran `npx webpack` in a repo with no webpack config, so it failed on every push and said nothing. ci.yml runs the gate and unit tests, types, lint, a build and the browser checks.
- DO run them with `npm run build && npm run e2e`, or one file with `npm run e2e -- e2e/office.e2e.mjs`. scripts/e2e.mjs starts the server on port 3190 and runs every e2e/*.e2e.mjs, two files at a time, each check in a browser of its own.
- DO add a check as a plain sentence in the file for its area, importing `launch` and `test` from e2e/report.mjs (e2e/desktop-helpers.mjs wraps them as `check`), so a failure saves a picture and prints what was on screen. Shared steps go in that area's helpers file.
- DO set things up and read results through `window.__aios`, but use a real mouse and keyboard for the thing being checked. Never set `.value`.
- DO wait with `until()`, never a long sleep, and press only what has stopped moving (`settled`). A window opens at 86% of its size, so an early press lands beside the button.
- DO start scripts/stub-model.mjs for anything that calls a model, and point the "lmstudio" provider at it. Never reach a real provider.
- DON'T bend a check that fails because the app is wrong. Fix the app.
- DO add each new pure module to `include` in tsconfig.test.json, or its tests have nothing to import.
- KNOW that a reload breaks off requests with "Failed to fetch" while the page's code still runs. `ask()` holds such a failure for 2.5 s after `beforeunload` or `pagehide` (`holdIfLeaving`, src/lib/leaving.ts), so a run that was cut off is not saved as failed. Await it in any other fetch whose failure is saved.
- DO decide about backups for each new saved store: in the catalogue, or in `NEVER` with a reason. A test fails otherwise.

## Measuring, lazy parts and light themes (2027-01-01)

- DO compare speed only between two builds started on the same machine, in turns. Two CI runs of the same code differed by 18%, which was more than the change being measured.
- KNOW that less JavaScript in the first download makes a slow connection faster and leaves a fast one alone. Say which.
- DO run `npm test` before a commit and read its whole output. A pipe into `tail` hides the gate's own failure.
- DO record a new setting, app, shortcut or saved store with `node scripts/inventory.mjs --write`. Never to get rid of a name that went missing: that is the failure the file is for.
- DO use `--accent-ink` for words in the accent colour and `--accent` for borders, fills and icons. On a light theme the plain accent is too faint at 11px.
- DON'T draw a popover inside `.glass` with `position: fixed`. A backdrop filter makes its box the one that fixed children are placed in.
- KNOW that a key pressed with nothing focused has `window` as its target, and `contains()` throws on it. Check `instanceof Node` first.
- DO ask what the private-data gate learned from a turn before cutting it from a conversation: that private data was read, and which addresses the agent made up (`standIn` in aios-thread.ts). Dropping the second let a file the agent wrote turn its own address into one of the person's.
- DO give a new shell part to `lazy-parts.tsx`. Three tests follow every static import from the first screen and fail on a heavy one.
