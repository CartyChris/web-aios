# Design tokens and rules for the shell

One block of `--os-` custom properties sits at the top of `src/app/globals.css`.
It adds to the theme variables (`--bg`, `--text`, `--accent`, `--radius`, `--glass`,
`--motion`); a theme still decides colour, and these decide measure and motion.
The prefix is deliberate: Tailwind owns `--radius-sm`, `--text-xs` and `--ease-out`.
`tests/design-tokens.test.mjs` fails if a name here is missing, renamed or unprefixed.

## Tokens and when to use which

| Family | Names | Use |
|---|---|---|
| Space, 4px base | `--os-space-1`, `--os-space-2`, `--os-space-3`, `--os-space-4`, `--os-space-5`, `--os-space-6` | gaps and padding: 4, 8, 12, 16, 24, 32 |
| Radius, follows the user's `--radius` | `--os-radius-xs`, `--os-radius-sm`, `--os-radius-md`, `--os-radius-lg`, `--os-radius-pill` | small chrome buttons, controls, cards and panels, big panels, chips |
| Elevation | `--os-elev-1`, `--os-elev-2`, `--os-elev-3`, `--os-elev-4` | resting, unfocused window, menu or palette, focused window |
| Type | `--os-text-2xs`, `--os-text-xs`, `--os-text-sm`, `--os-text-md`, `--os-text-lg`, `--os-text-xl` | 11, 12, 13, 14, 16, 20 px. Nothing in the shell is smaller than 11 |
| Motion | `--os-dur-1`, `--os-dur-2`, `--os-dur-3`, `--os-ease-out`, `--os-ease-in-out` | press, hover and fade, enter. 90, 130, 180 ms times `--motion` |
| Focus | `--os-focus-ring`, `--os-focus-offset` | the only focus outline; 3px under `prefers-contrast: more` |
| Touch | `--os-touch` | 40px, the smallest finger target in the shell |
| Washes | `--os-wash-1`, `--os-wash-2`, `--os-wash-3` | hover, selected, pressed tints made from `--text`, so they show on light themes |
| Muted text | `--os-muted` | secondary text, placeholders, labels; 4.5:1 on every built-in theme |
| Status text | `--os-warn`, `--os-ok`, `--os-danger` | warning, success and error words and glyphs; darkened on light themes (`data-scheme="light"`) to 4.5:1. `--warn`, `--ok` and `--danger` are for fills and borders |

## Shared classes

`os-btn`, `os-input`, `os-chip`, `os-card` (existing), and `os-icon-btn` (28px, 40px on touch),
`os-win-btn` and `os-dot` (window chrome), `os-menu-item`, `os-kbd`, `os-tap` (a link that
must be a finger target), `os-scrim` (the dimmed layer behind the launcher and palette),
`os-empty` with `os-empty-title` (an empty, loading or error state).

## Rules

1. Targets: 40px on a coarse pointer (`--os-touch`), 28px with a mouse. A new control uses a
   shared class or its own `@media (pointer: coarse)` rule that reads `--os-touch`.
2. Type: 11px is the floor. Do not write `text-[9px]` to `text-[10.5px]` in the shell or Settings.
3. Motion: animate `transform` and `opacity` only, with `--os-dur-*` and `--os-ease-out`.
   No bare `transition`, `transition-all`, `transition-colors` or `box-shadow` in a transition.
   Durations are 0 under `prefers-reduced-motion` and `.motion-off` (they multiply `--motion`).
4. Tints: use `--os-wash-*`. `bg-white/N` and `border-white/N` are remapped to them, but a new
   surface should not rely on that. Hover tints stay behind `(hover: hover)`.
5. Text: secondary text is `--os-muted` (`text-[var(--muted)]` is remapped to it). Never lower
   its opacity to make it quieter.
6. Blur: write `backdrop-filter` unprefixed only. One blur per stack. A full-screen layer is
   `os-scrim`, which has no blur on a touch screen or under reduced transparency. Glass bars keep the blur the person chose.
7. Elevation comes from `--os-elev-*`, not `shadow-[...]`.
8. Overlays are named dialogs (`role="dialog"`, `aria-modal`, `aria-label`) and every empty
   state has a title, one line of help and a way out (`os-empty`).
9. Leave `--os-top` (40px plus the safe area) alone: `workArea()` in `src/kernel/wm.ts` assumes it.
10. Phone: no feature behind `lg:` or `md:`, solid panels under lists, `[data-narrow-hide]`
    rather than Tailwind `hidden` against component classes (docs/LESSONS.md).

## How it is checked

- `tests/design-tokens.test.mjs`: names, prefixes, durations, reduced motion, touch and
  pointer sizes, muted contrast on every theme, remapped washes, blur, transitions, type floor.
- `tests/shellnav.test.mjs`: launcher ranking and arrow keys, palette snap entries.
- A browser audit (targets under 40px, contrast, controls without names, focus ring, leftover
  animation under reduced motion) was run before and after; numbers are in the commit message.
