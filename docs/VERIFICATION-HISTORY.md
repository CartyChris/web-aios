# What was measured in the first builds

This stood in the README until 2026-12-29. The numbers were true when they were written, for the
code of that time, and are kept as they were. For what is checked now, and how, see the README.

Everything below was run against this code, not assumed.

| Check | Result |
| --- | --- |
| `npm test` | **204/204 pass** — transport, vision translation, SSRF guard, DEFLATE, ZIP, the browser bundler, 3D geometry and scene building, model-output coercion, project scaffolds |
| `tsc --noEmit` | clean |
| `next build` (from a deleted `.next`) | clean, zero warnings |
| `eslint .` | **0 errors, 0 warnings** |
| WASM DEFLATE round-trip | every case re-inflates byte-identically through Node's `zlib.inflateRawSync` — the same libz every `unzip` links against |
| Compression ratio | 389 KB of this project's own source → 117 KB (30%); a 5 KB JS file → 1.7% |
| WASM in a real browser | fetched as `application/wasm`, instantiated, compressed — 20 KB module |
| **Live preview: React + TypeScript** | a typed multi-file project renders, `useState` increments 0 → 3, a relative import of a second module resolves, imported CSS applies |
| **Live preview: three.js** | a lit torus knot renders in WebGL with `OrbitControls` resolved from the addons path to the same pinned version |
| **The disappearing river** | a river plane lying 2cm above a 70m ground plane, sampled across a full orbit and two pitch changes: **9/9 camera angles keep it visible** (31k → 4.4k → 40k pixels as it foreshortens, never 0). Under the old painter's algorithm it vanished from most angles |
| **Forge 3D geometry contract** | all nine primitives measured: each fits a 1×1×1 box centred on its origin, so `scale` is size in metres for every shape. A 4m cylinder measures 4.00m tall |
| Forge 3D rotations | 90 in the document produces exactly π/2 on the object |
| Forge 3D camera framing | with a 200m ground plane present, the framing distance is **>4× closer** than framing the full bounds — it frames the village, not the grass |
| Forge 3D particles | emitters spawn, age, fall under gravity per second not per frame, and honour a pool budget |
| Forge 3D persistence | the open scene survives a reload and a viewport resize (7 objects · 22 parts · 3 lights · 1 fx, intact) |
| Asset thumbnails | six seed assets render as lit three.js geometry with contact shadows, through one shared WebGL context |
| **Model picker** | **445 of 445** OpenRouter models listed live, with no key; typing "image" narrows to 274; each row shows context window, price, and vision/tools/image badges |
| OpenRouter video | verified there are **zero** video-output models across all 445 — so video stays on the direct providers and the UI says so rather than offering a dead option |
| Arcade | Snake 0 → 10 with death detection · 2048 0 → 304 across 24 moves · Minesweeper 144 cells, flood-fill reveal · Breakout 3 lives |
| Easter eggs | Konami summons a dragon · "matrix" swaps the theme and reverts · "drop" drops every icon to the floor · "party" toggles cleanly on and off |
| Desktop pet | click produces a speech bubble; with no key it falls back to a written line instead of an error |
| All 28 apps mount and render | opened every one from the OS terminal: 29 surfaces (Terminal twice), **0 blank panes**, 0 stuck loaders |
| Phone at 402 × 874 | Forge 3D stacks viewport over panel, touch-sized controls, scene survives the resize |
| Console on boot and through a full session | **0 errors** |
| Calculator expression parser | 6/6 including right-associative `2^3^2 = 512` |
| SSRF guard | 10/10 attack vectors refused (incl. `169.254.169.254`, `::1`, `file://`) |
| Phone shell at 402 × 874 | renders; AI Studio's 15 targets stack with no horizontal overflow (`scrollWidth === innerWidth`) |
| Icon coverage | 0 emoji in `src/`; five places that printed an icon *name* as text now render the glyph |
| Marquee + multi-drag | 5/5 selected by rubber band; group moves with identical deltas |
| Widget sandbox | frame is `allow-scripts` only; reaching the parent throws `SecurityError` |
| ZIP output | `unzip -t` verifies CRCs; method 8 and method 0 entries both parse |

### The 3D pass, and what the tests caught in it

Two defects surfaced while writing the tests for the new renderer, both silent:

- **The torus broke the geometry contract.** Its tube is 0.3 deep, so `scale.z` meant
  0.3 × what you asked for. Nothing errors; rings are just quietly the wrong thickness
  forever. Normalised like everything else.
- **`stackedCount` undercounted by one.** It only scanned forward, so with every object
  at the origin the last one had nothing after it and was reported as fine — in the exact
  case the function exists to catch.

### Three bugs an earlier pass found by measuring rather than guessing

1. **Desktop icons did nothing when clicked.** `setPointerCapture` on the surface — which
   the drag needs — makes the browser retarget the compatibility mouse events to the
   capture element, so an icon's own `onClick` and `onDoubleClick` could never fire. A
   real double-click logged `click@SURFACE, click@SURFACE, dblclick@SURFACE` and opened
   nothing. Activation is now decided in `pointerup`, which also gets touch right.
2. **Two arcade games updated state from inside a state updater.** `setScore` within
   `setGrid`'s updater updates one component while another renders; React logged it, and
   it would double-count in StrictMode. Both now compute the whole move first and commit
   after.
3. **Every easter egg but one was unreachable.** The key-sequence listener depended on the
   whole settings object, so any settings write re-subscribed it and wiped the partial
   sequence — and party mode writes an accent every 120ms. It now reads settings through
   `getState()` and depends only on `funMode`.

**Not verified: anything that needs a provider key.** No API key was used, so every model
call in this OS is covered by tests against the request bodies and recorded frames rather
than a real socket. Concretely, these are built to each provider's documented shape and
have **never been run against the live service**: image generation, video generation and
its polling loop, AI project and widget generation, Forge 3D's build and vision-review
passes, Asset Studio's composer, and the pet's one-sentence reply. What *is* proven is
everything downstream of the model: the exact JSON that goes on the wire in all three
dialects including images, that a project parses and links and runs, that a scene applies
and renders, and that each of them degrades to something sensible when the call fails.

**Also not verified:** a live MCP handshake against a real Godot, Unity or Unreal server
— the client is written to the 2025-06-18 spec and handles both the JSON and SSE response
forms, but no editor was running to answer it. The Bridge companion daemon was never
executed; it ships as source for you to run.

One thing the test harness could not reach: **clicking inside a widget's iframe.** Its
synthetic clicks do not cross an iframe boundary at all — a same-origin control frame
ignored them too — so this is a limitation of the automation, not of the sandbox. What
*is* proven is that scripts run inside the frame, that DOM APIs work there, and that the
frame cannot reach the host page. Ordinary mouse input into an iframe is standard browser
behaviour that does not depend on this code.
Service-worker registration was blocked by the preview browser's sandbox; the worker and
manifest are served correctly with the right MIME types, so install it in a real browser
to confirm.
