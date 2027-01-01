# Web-AIOS

A fully customizable AI/agent desktop operating system for the web. It began as nineteen
single-file harnesses and bundles, consolidated onto one kernel and deployable to Vercel as
a single Next.js app — installable as a PWA on desktop and iPhone.

```bash
npm install
npm run dev          # http://localhost:3000
npm test             # the integrity gate and the unit tests
npm run build && npm run e2e   # every app in a real Chrome
```

Rebuilding the WebAssembly compressor is optional — `public/deflate.wasm` is
committed, so a clone needs no Rust toolchain:

```bash
rustup target add wasm32-unknown-unknown
cargo build --release --target wasm32-unknown-unknown --manifest-path wasm/deflate/Cargo.toml
cp wasm/deflate/target/wasm32-unknown-unknown/release/waios_deflate.wasm public/deflate.wasm
```

---

## What it is

A real desktop metaphor in the browser, not a dashboard that looks like one:

- **Window manager** — drag, resize from eight edges, edge-snap to halves and quadrants,
  maximize, minimize to a tray, cascade, tile, pin across workspaces, nine workspaces,
  full session restore.
- **A real desktop** — drag a rubber band to select icons, move one or a whole selection
  anywhere, rename, nudge with arrow keys, reach with Tab and walk with arrows, tidy to a grid. Pin any app, any app *you*
  built in Studio, or any file, dropped exactly where you right-clicked.
- **Widgets you describe in a sentence** — the model writes one, it runs sandboxed on
  your desktop, and it exports as a standalone HTML file you can open or embed anywhere.
- **AI Studio** — build *anything* with a model, across **15 targets**: a page, a React
  app, a full-stack product, an installable PWA, a canvas game, a three.js scene, React
  Three Fiber, an Express or FastAPI service, a Node CLI, or a Godot / Unity / Unreal
  project. Plus image and video generation.
- **Live preview for everything with a browser runtime** — React, TypeScript, JSX and
  three.js are transpiled and linked *in your browser*, so a generated project runs
  before you have installed anything. Install it and it becomes a real app with a
  desktop icon, still exportable as source.
- **Forge 3D** — a real WebGL world builder. Describe assets, NPCs, player models, whole
  maps, particle effects or a lighting setup and a model builds them out of nine
  primitives with rotations, PBR materials, transparency and soft shadows. Then **let it
  look**: the viewport renders to a PNG and goes back to a vision model, which can see
  that the roof floats and fix it.
- **Asset Studio** — describe a prop and a model composes it out of primitives, with a
  real lit thumbnail rendered from its own geometry.
- **A real agent harness** — a ReAct loop built from scratch over three modules: an LLM
  module, a tool module, and the loop that encapsulates both. Ten tools, nine of them
  deterministic. Every run has a definition of done that can fail, every destructive tool
  asks a named person first, and every step leaves a span. AIOS Chat, Agent Loop and
  DeepSeek Harness runs can be resumed after a reload or a failure.
- **65 apps**, every one code-split and loaded on first open.
- **Find** — one box over the text of everything saved here: files, notes, chats, tasks,
  calendar, memories, research and bookmarks. A result opens the message or event itself.
  Cmd/Ctrl+Shift+F, or from the command palette.
- **An assistant that knows your day** — it can read and change the calendar, tasks and
  memories. Each change is asked about first, and can be undone. After it has read something
  private, an address or search it made up is shown to you before it goes out.
- **A model that fails is not the end** — a busy model is asked again, and if it still does
  not answer, the backups you chose are asked in turn and a notice says which one answered.
  The budget is never stepped around.
- **Agents that look first** — Agent Loop, Agent Swarm and Deep Work can read the web, your
  files or your memories before they start, and say where a fact came from. In every AI app,
  memories that fit a question can go along with it. All of it is off until you turn it on.
- **Automations** — "every weekday at 8, look at my calendar and tasks and write me a plan".
  Six starters, a spending limit per run and per day, and one switch for all of them. They
  run only while Web-AIOS is open; what was missed is offered, not run.
- **Real projects in Code Studio** — open a public GitHub project or gist, search it, edit
  it, ask a model for changes you accept one at a time, and take the result out as a patch.
- **An office suite** — Writer (page setup, comments), Sheets (freeze panes, colour rules,
  styles kept in .xlsx and .ods), Impress (speaker notes), Base (joins, subqueries, results
  as tables or charts), Draw and Math, reading and writing Office and LibreOffice files.
- **Games** — Solitaire, Chess with PGN, Sudoku and more, and an arcade with Snake, Breakout,
  2048 and Minesweeper, plus eight secrets hidden around the OS.
- **A Terminal that is a shell** — pipes, redirects, variables, `if` and `for` over the OS's
  own files. A failed command never empties the file it was pointed at.
- **Whole backup and restore** — everything saved here in one file, with keys taken out.
  Restore all of it or only parts, and undo the restore. GitHub projects opened in Code
  Studio are left out; Settings offers their changes instead.
- **All windows at once** — Cmd/Ctrl+Shift+E shows every window and desktop, live. Snap from the
  green button, resize two snapped windows by the edge they share, and rest the mouse on a dock
  icon to see that app's windows. Quick settings has light and dark, do not disturb and more.
- **17 selectable OS profiles** — Web-AIOS, WebOS All-Out, GenAI-OS, NovaOS, Aurora
  Mycelium, Mac OS Platinum, Aqua, Sequoia, Windows 95, Vista Aero, Windows 11 Fluent,
  Ubuntu Yaru, Tokyo Night, CRT Phosphor, Swiss Paper, Amiga Workbench, Night City.
- **Customization down to the token** — 58 themes, 20 kinds of wallpaper, fonts,
  radius, glass blur, UI scale, density, window opacity, dock position and contents,
  widgets, keybindings. Every CSS custom property is editable by hand.
- **96 desktop pets** that talk back — three fidelities from flat outline to blinking,
  breathing and tail-swaying, 24 personalities, and a one-sentence reply from
  whichever model you have loaded when you click one (capped at 60 tokens, with written
  fallbacks so it still has something to say offline).
- **A voice for the assistant** — 16 tone presets and an "about you" note, layered
  over the task prompt in every app that talks to a model.
- **A bespoke icon set** — 132 glyphs drawn for this OS on a 24×24 grid, stroked at
  1.6 in `currentColor`. No emoji anywhere: emoji are a different picture on every
  platform, carry their own colour that fights the active theme, and sit on a baseline
  instead of a grid. Every icon inherits its app's accent and re-colours with the theme.
- **Provider-agnostic AI** — 15 providers including local Ollama and LM Studio, with BYO
  keys that are saved only in your browser. In Chat, ask two to four models the same question
  and compare answers, time and cost; editing a question keeps both versions. Click the
  model in the top bar for a searchable list of **every** model the provider offers
  (OpenRouter lists without a key), each showing context window, price and whether it can
  see or draw.
- **Live web access** — on by default. OpenRouter can hand *any* model a web search
  tool, so an answer about something that changed last week is not a guess from a
  training cutoff.
- **Phone shell** — below 768px the OS becomes a phone OS: home screen, pages, app
  switcher, safe-area insets. Same kernel, same apps.

---

## Stack

| Layer | Choice | Why |
| --- | --- | --- |
| Framework | Next.js 16.4 (App Router, Turbopack) | Vercel-native; route handlers give the AI relay and fetch proxy a home |
| UI | React 19.3 | `useSyncExternalStore` for viewport/hydration; the new hooks lint caught real bugs |
| Styling | Tailwind v4 over CSS custom properties | Theming is token substitution, so a theme change is instant and total |
| State | zustand 5 + `persist` | Small, no provider tree, and survives reload |
| Types | TypeScript 5.9 strict | — |
| Transport | Hand-rolled multi-dialect streaming client | See below — text *and* vision |
| Compression | Rust → WebAssembly (`wasm/deflate`) | ~20 KB of wasm instead of 40-90 KB of JS, fetched only on export |
| 3D | three.js (WebGL) | A depth buffer, real primitives, PBR materials and soft shadows — see below |

**Why not the Vercel AI SDK.** Ollama and LM Studio run on the user's own localhost,
which a serverless function physically cannot reach — those calls have to leave from the
browser. Since a second, client-side code path was unavoidable, one transport that both
the route handler and the browser import (`src/lib/ai-transport.ts`) is simpler and more
portable than two. It speaks three wire dialects (OpenAI, Anthropic, Google) and
therefore accepts any OpenAI-compatible base URL you paste in.

---

## Architecture

```
src/
├── kernel/          the OS itself — no rendering
│   ├── wm.ts            window manager: geometry, z-order, workspaces, snapping
│   ├── settings.ts      every customization field + token resolution
│   ├── profiles.ts      the 17 OS personalities
│   ├── themes.ts        palettes, wallpapers, pets, font stacks
│   ├── registry.tsx     app manifests; each entry is a lazy import
│   ├── search.ts        the index behind Find, the palette and search_os
│   ├── automation-run.ts  runs automations, one at a time
│   ├── repos.ts         GitHub projects, in a database of their own
│   ├── backup.ts        whole backup and restore
│   ├── vfs.ts           one filesystem every app shares
│   ├── bus.ts           typed pub/sub so apps talk without importing each other
│   └── types.ts
├── shell/           the desktop
│   ├── Desktop.tsx      root, token application, keybindings, cross-app messaging
│   ├── MobileShell.tsx  the phone paradigm
│   ├── Window.tsx       chrome, drag, 8-way resize, snap zones
│   ├── Dock.tsx  TopBar.tsx  Launcher.tsx  CommandPalette.tsx
│   ├── Widgets.tsx      9 kinds of draggable desktop widget
│   ├── Wallpaper.tsx    procedural wallpapers on one canvas
│   ├── DesktopIcons.tsx marquee selection, multi-drag, free placement
│   ├── PinPicker.tsx    pin any app, built app or file to the desktop
│   └── icons.tsx        the drawn icon set + desktop pets
│   ├── pets.ts          96 species as descriptions, not drawings
│   └── userapps.ts      apps you built — html documents and real projects
├── apps/            one file per app; the office suite is in apps/office/
├── lib/             transport, providers, hooks, zip + deflate, project targets,
│                    the browser bundler, the MCP client, the 3D renderer
├── wasm/deflate/    a DEFLATE encoder in Rust, compiled to WebAssembly
└── app/api/         ai · cloudbrowser · harness/mcp · mcp · proxy · read · web · yt
```

Three ideas carry the whole thing:

1. **Everything visual is a CSS custom property.** No component knows a theme exists;
   they read tokens. That is what makes "fully customizable" tractable instead of a maze
   of conditionals — and why the Tokens tab can expose raw values safely.
2. **A profile is a bundle of those tokens plus layout.** Picking "Windows 95" changes
   palette, corner radius, titlebar style, dock position and glass in one move, because
   a theme that only changes colour leaves you with macOS traffic lights in teal.
3. **The kernel never renders and the shell never computes.** Which is why the same app
   file works unchanged in a floating window and full-screen on a phone.

An app also never learns its own size. The window body is a CSS container, so a two-pane
app stacks when its *surface* is narrow — in a 380px window on a desktop just as much as
full-screen on a phone — without a single viewport media query in any app file.

---

## The apps

The main ones; the launcher lists all 65.

**AI & agents** — Chat (threads, personas, versions, model comparison) · Agent Swarm (five formations,
bounded concurrency, budget stop, reconciliation pass) · Deep Work (staged plans with
gates that can fail) · Agent Loop (plan → act → verify → learn, with an independent
verifier) · Memory Vault (capture, reflect, recall) · Observatory (span trees, local
heuristics, cost)

**Research** — Atlas (crawl, extract claims, derive confidence from corroboration, cite
everything, kept as a list of missions) · Profiler (staged analysis that labels every line observed or inferred) ·
Signals (feeds, severity, 7-day histogram, brief)

**Build** — **AI Studio** (15 targets, live preview, image and video, MCP) · Code Studio
(editor, live preview, AI edits with automatic snapshots, GitHub projects) · **Forge 3D** (AI world
building, real lighting, particles, vision review) · **Asset Studio** (describe a prop,
AssetForge-compatible schema) · Builder Labs (blueprint, test matrix, release pilot,
dependency sentinel, design system, game feel)

**Office** — Writer · Sheets · Impress · Draw · Math · Base

**Games** — Arcade (Snake, Breakout, 2048, Minesweeper, and the secrets) · Solitaire · Chess ·
Sudoku · Blocks · Five · Starfall

**Productivity & system** — Notes · Calendar · Task Board · Automations · Find · Focus ·
Calculator · Files · Terminal · Browser · Media · Media Deck · Personalize · Settings · System Monitor · Bridge

---

## Why Forge 3D is WebGL now

It used to be a software painter: project every face, sort by centroid depth, fill back
to front. That is fine for a handful of boxes and wrong the moment a scene has a large
flat surface. A ground plane's centroid can sit *nearer* than a river lying on top of it,
so the ground paints last and the river disappears — and only from some angles, because
it depends entirely on where the centroids land. No amount of tuning fixes a painter's
algorithm; a per-pixel depth test does.

Moving to the GPU brought the rest of what was missing: every primitive is now the shape
it says it is rather than its bounding box, parts rotate, materials have roughness and
metalness and transparency, and there are shadows — which are most of what tells you an
object is sitting on the ground instead of floating above it.

**The geometry contract.** Every primitive is normalised to fit exactly inside a 1×1×1
box centred on its own origin, so `scale: [2, 0.4, 3]` means two metres wide, forty
centimetres tall, three deep — for a sphere exactly as much as for a box. Without that a
model has to know a cone's height is its `height` parameter but a capsule's is
`length + 2 × radius`, and it will get it wrong. There is a test asserting it for all
nine shapes.

`wedge` and `pyramid` exist because a roof is the single most common thing anyone asks
for and neither a box nor a cone is a roof.

## Why generated maps used to arrive in one heap

The map brief said `"entities": [ ...entities... ]` and never defined what an entity
*was*. The model was never told an entity has a `position`, so it never wrote one, every
object defaulted to `[0,0,0]`, and a fourteen-object village rendered as one object with
thirteen more hidden inside it.

Three things fix it, and all three are tested:

1. Every brief now writes out the entity shape in full, with a worked example carrying
   real numbers, and says plainly that this is the field that decides whether the scene
   works.
2. Coercion is forgiving. `["12", "0", "-8"]` is a position, not garbage — models write
   numbers as strings often enough that rejecting them silently re-creates the same heap.
3. If a reply still comes back stacked, it is detected and spread onto a ring, and you
   are told it happened rather than left wondering why your village is one object.

## The harness

An agent is not a model. It is a controlled workflow, and the model is the smallest,
most swappable part of it. `src/lib/harness/` is the rest, in six layers:

| Layer | The production question it answers | Where |
| --- | --- | --- |
| Trigger | What started this, and was it a duplicate? | `types.ts` — every run carries a `TriggerEvent` with a dedupe key |
| Orchestration | How far may the agent go? | `loop.ts` + `config.ts` — **every limit is a field on `LoopConfig`**, never a literal |
| Tools | Which numbers are computed, not improvised? | `tools.ts` — 9 of 10 are deterministic |
| Trusted context | What may it see, and what was withheld? | `context.ts` — a cache-stable prefix and a ledger of everything dropped |
| Control | Who decides it is done? | `dod.ts` — a definition of done that can fail, and approvals |
| Runtime | Can I read the receipt of a bad run? | `trace.ts` + span emission in `ask()` |

Everything under `src/lib/harness/` imports nothing from `@/`, touches no `window`, and
never calls `Date.now()` or `Math.random()` directly — dependencies arrive as parameters.
That is what makes it testable against a scripted fake model, with no browser.

**Traces are the receipts.** `ask()` now emits a span for every model call in the whole
OS — open before the request, closed after, same id, so a call that hangs or throws is
still visible. Observatory had subscribed to `bus.on("span")` since it was written and
nothing had ever published one: a viewer with no producer.

**A run that cannot be judged is not allowed to start.** `dodValidate` rejects a
definition of done with no criterion that can fail, because one that always passes is
worse than none — it manufactures confidence. And a run that exhausts its step cap
answers **empty**, never a best guess: a fabricated answer at the limit is how a harness
reports success it did not achieve.

**The improvement loop closes in one action.** `taskFromFailure` turns a production
failure plus a signed correction into a golden-set task. An unsigned correction is
refused — it is an opinion, not a decision.

## The integrity gate

`npm run check` is adapted from GlassBox's `check.py` and catches what a type-checker and
a linter cannot: wiring that is perfectly well-typed and points at nothing. It verifies
every `<Icon name>` resolves (the component falls back silently, so a typo is otherwise
invisible), every `appId` exists in the registry, every lazy import resolves on disk,
every persist key is unique, no emoji, and no stray `console.log` outside a template
literal. It found two real bugs on its first run.

`window.__aios` is the external control surface, also from GlassBox — the stores, the
registry, the bus, `ask`, plus `open`/`snapshot`/`waitFor`. Without it, verifying this OS
means poking at the DOM and hoping the shape has not changed.

## How AI Studio actually previews a project

A single HTML file previews itself. Everything else would normally need
`npm install && npm run dev` before you could see one pixel, which makes "generate a
project" feel like filing paperwork. So `src/lib/preview.ts` bundles in the browser:
inside a sandboxed iframe it transpiles each file with Babel, walks the import graph
depth-first, turns each module into a blob URL with its specifiers rewritten to point at
its dependencies' blob URLs, and maps bare imports through an import map to a CDN.

Depth-first is not a style choice — a blob URL's contents are fixed when it is created,
so a module can only be built once every module it imports already has a URL.

Two details that are load-bearing: `react-dom` is pinned with `?external=react`, because
otherwise the CDN serves it a second copy of React and every hook throws "invalid hook
call" in a project that is perfectly correct; and `node:` specifiers are never mapped,
because a 404 in an import map takes the whole page down silently.

The exported project has none of this. It is ordinary source with a real `package.json`.

## Driving a real engine

Godot, Unity and Unreal are programs, not APIs. AI Studio's **Engines & MCP** tab speaks
the Model Context Protocol over Streamable HTTP: initialize, `tools/list`, `tools/call`.
Point it at a running editor's MCP server and a prompt can open a scene, add a node or
build the project.

Tool calls are requested from the model as a JSON block rather than through each vendor's
own function-calling schema. That is deliberate: it works identically on every
provider including a local Ollama, and a desktop OS whose headline feature only works on
two vendors is not much of an OS.

A localhost MCP server is called straight from the browser — a serverless function has no
route to your machine — so it must send CORS headers for this origin. Public servers can
go through `/api/mcp`, which applies the same resolved-IP SSRF check as the fetch proxy
and therefore refuses private addresses by design.

---

## Deploying to Vercel

```bash
npx vercel          # preview
npx vercel --prod   # production
```

Or push to GitHub and import the repo — Vercel detects Next.js and needs no
configuration. `vercel.json` only names the build command and adds security headers and service-worker
caching rules.

**Environment variables are entirely optional.** Set any of these to give visitors a
working desktop without their own key:

```
OPENAI_API_KEY   ANTHROPIC_API_KEY   GOOGLE_API_KEY   OPENROUTER_API_KEY
GROQ_API_KEY     DEEPSEEK_API_KEY    MISTRAL_API_KEY  XAI_API_KEY
TOGETHER_API_KEY
```

A key the user enters in Settings always takes precedence over the deployment's.

> **If you deploy publicly, set at most one key you are willing to have used by
> anyone who finds the URL** — `/api/ai/chat` has no authentication, by design, because
> the app is built to be used with your own key. Add Vercel's Deployment Protection, or
> leave the env vars unset and let each visitor bring their own.

---

## Installing as a PWA

**iPhone** — open in Safari → Share → *Add to Home Screen*. It launches full-screen with
`viewport-fit=cover`, a standard status bar, and `env(safe-area-inset-*)` respected on
every fixed edge, so the Dynamic Island and home indicator never cover content.
The browser checks open every app at 402 × 874.

**Desktop Chrome/Edge** — the install icon in the address bar.

The service worker is network-first for navigations (a deploy is picked up immediately)
and stale-while-revalidate for assets. After one visit the desktop also opens offline, and a
deploy clears the last one's files. `/api/*` is never cached: a cached model response
or a cached proxied page would be actively wrong.

---

## Privacy

- API keys live in this browser's `localStorage` and nowhere else. They go only to the
  provider you pick, on a request you make, and are **stripped from every profile
  export and every backup**.
- `/api/proxy` resolves each hostname and refuses private, loopback, link-local,
  carrier-grade-NAT and cloud-metadata addresses — checking the resolved IP, not just the
  name, because DNS can lie. Redirects are followed manually so every hop is re-checked.
  It sends none of your cookies.
- No analytics, no telemetry, no accounts. Files, chats and settings are saved in
  this browser. What a model or a web page needs to answer you is sent when you ask.

---

## Verification

| Command | What it proves |
| --- | --- |
| `npm run check` | the integrity gate described above, in under a second |
| `npm test` | the gate, then about 2,650 unit tests over the pure modules, the server routes and the bridge |
| `npm run typecheck` | TypeScript strict. On a fresh clone, run `npx next typegen` first |
| `npm run lint` | ESLint with the React Compiler rules |
| `npm run build && npm run e2e` | a production build, then every app opened in Chrome at desktop and iPhone size, plus checks of what a person does in the AI apps, the desktop, the office suite, Code Studio and Automations, and the contrast of every word on a dark and a light theme |

`npm run e2e -- e2e/office.e2e.mjs` runs one file. It needs Chrome on the machine and no key:
anything that calls a model talks to a scripted stand-in (`scripts/stub-model.mjs`). GitHub
Actions runs all five on every push, and keeps the screenshots for a week.

**Not verified.** No automated check uses a real provider key, so what a real model answers,
image and video generation, and a real bill are not covered. There was no real iPhone and no
Safari in the latest round. Exported documents were not opened in the real Excel, Word or
PowerPoint; LibreOffice and Python readers were used
to read some of them back during the work. No Godot, Unity or Unreal
editor was there to answer the MCP client. Bridge folder sync was tested on Linux with a test
folder, not on a Mac. 44 of the 78 cloud models in the built-in list have no built-in price: the
provider's live list is used when it has one, otherwise the cost is shown as unknown and the
budget counts a cautious rate.

The measurements of the first builds are in
[`docs/VERIFICATION-HISTORY.md`](docs/VERIFICATION-HISTORY.md). What each round built, measured and left open is in
[`docs/HANDOFF-2026-09-20.md`](docs/HANDOFF-2026-09-20.md), and the rules learned on the way in
[`docs/LESSONS.md`](docs/LESSONS.md).

---

## A note on where this lives

Keep this project **outside iCloud Drive**. The Desktop and Documents folders are synced
by default, and macOS will make `node_modules` files "dataless" — builds then fail with
`ETIMEDOUT` or `Need authenticator (os error 81)` on random files. Move it to
`~/Developer/` or exclude the folder from sync if builds start failing for no reason.

---

## Provenance

Every source app and where it went: [`docs/PROVENANCE.md`](docs/PROVENANCE.md).
