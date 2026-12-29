# Better Markdown Reading v2 — architecture & design notes

> Status: 2.0.6 (local relative-path images resolve through the host's file resource and authenticated `/api/file` route; 2026-12-29. 2.0.5 added host-safe chrome layering, collapse/expand visibility tracking, keyboard host-overlay gating and selection quote into the composer; 2.0.4 added multi-instance chrome scoping for split/floating panes; DSH 0.4.0-rc.1 compatibility in 2.0.3; otherwise the 2.0.2 from-scratch rewrite + extended math syntax + top toolbar & KaTeX 0.18.7 alignment). User documentation lives in [README.zh.md](../README.zh.md) (primary) and [README.md](../README.md). The implementation contract is [SPEC.md](SPEC.md).

## Why a rewrite

v1.0.x layered its features on top of the host `MarkdownText` renderer and Shiki. That kept the plugin small, but it inherited the host's DOM and layout work: a 436 KB document became roughly 40k DOM nodes, every heading change touched a sticky toolbar inside the scroller, and Chromium responded by laying out the whole document (17–18k layout objects, tens of milliseconds per heading). No amount of memoisation could remove those costs, because the sticky element and the host renderer were inside the scroll path.

v2 therefore changes the rendering stack, not the tuning:

1. **No host MarkdownText, no Shiki, no `@deepseek-ai/dsh-client-ui-primitives` in the client.** The plugin has its own `markdown-it` renderer (source-available in `src/client/parser.js`) and its own block DOM.
2. **No sticky elements.** Every persistent piece of chrome is a `position: fixed` portal under `document.body`; the scrolled document contains only the article.
3. **No React state on the scroll path.** Progress goes straight to a ref-held `transform` in one `requestAnimationFrame`; the active outline heading is driven by an `IntersectionObserver` and only commits when the id actually changes.
4. **Browser-native virtualization.** Each top-level block is a `.v2-block` wrapper with `content-visibility: auto; contain-intrinsic-size: auto <estimate>`. Chromium skips layout, paint and hit-testing for blocks far outside the viewport; there is no virtual-list library and no blank recycling window.
5. **Lazy KaTeX / highlight.js.** Math and code stay as cheap placeholders until a block comes within 600 px of the viewport; then `hydrateBlock()` renders it once.
6. **Parse once per settled text.** A trailing 160 ms debounce (420 ms max wait) coalesces streaming updates; unchanged text is never re-parsed.

## Data flow

```
props.content.text
   │  (settled text: parse in useLayoutEffect; streaming: trailing 160 ms, max wait 420 ms)
   ▼
parseDocument(text) ──► { blocks: [{ id, index, type, html, text, level?, lang? }],
                           headings: [{ id, level, text, blockIndex }],
                           stats: { words, cjk, units, minutes } }
   │
   ├─► React.memo(BlockList): one <div class="v2-block" data-v2-block-index/type/block-id>
   │        dangerouslySetInnerHTML={{ __html: block.html }}      (no per-block React components)
   │        │
   │        └─ IntersectionObserver(root = host scroller, rootMargin: "600px 0px")
   │                └─ queue → idle 380 ms → re-sort by live viewport → pumpHydration in ≤5 ms slices (≤1 heavy block/slice)
   │                        └─ hydrateBlock(el, block) → KaTeX / highlight.js / copy button (once)
   │
   ├─► headings ──► OutlinePanel (fixed portal); second IntersectionObserver marks activeId
   ├─► stats    ──► .v2-stats in the hero
   └─► findMatches(blocks, query) ──► SearchPanel + jump/flash (getBoundingClientRect + scrollTo)
```

The host scroller is discovered once per mount with `root.closest('[data-textpreview-body]')` and used as the `root` for both observers. The reader never owns scrolling: the browser scrolls natively, and jumps are ordinary `scroller.scrollTo({ top, behavior })` calls.

**Local images.** The document slot's standard `useResource(resourceAddress)` hook yields the selected file's live metadata. Once it reports `absolutePath`, the Reader passes `{ baseUri: document.baseURI, documentPath: absolutePath }` into `parseDocument()`. `resolveImageDestination` mirrors the host Markdown preview: it strips query/fragment suffixes, decodes URL escapes once, joins relative paths to the source document's directory, and turns the result into `…/api/file?path=…` through the authenticated route. HTTP(S) and data destinations remain untouched; a local destination that cannot yet be resolved is rendered as its alt text, then reparsed into an `<img>` when metadata arrives. The one-entry parse cache includes both base URI and document path, because identical Markdown under two directories resolves images differently.

## Decisions and trade-offs

### 1. Own the Markdown → HTML step

`markdown-it` is configured with `html: false`, `linkify: true`, `typographer: false`, `breaks: false` plus GFM tables and strikethrough, task-list checkboxes, safe link attributes (`target="_blank" rel="noreferrer noopener"`) and lazy images. Math is emitted as placeholders rather than rendered inline: `<span class="v2-math-inline" data-v2-tex="…">` / `<div class="v2-math-block" data-v2-tex="…">`. Fenced code is emitted as `<pre class="v2-code" data-v2-lang="…"><code class="v2-code-raw">…</code></pre>`. Math delimiters: inline `$…$` and `\(…\)`; block `$$…$$`, `\[…\]`, Typora-style multi-line `$ … $` and bare `\begin{equation}` / `align` / `gather` / `alignat` environments all lower to the same placeholders. mhchem (`\ce`, `\pu`) and compatibility macros (`\label`, `\eqref`, `\ref`, `\nonumber`, `\bm`, `\degree`) are enabled at hydration.

This is the one deliberate duplication of functionality with the host. It buys three things: (a) the host's Shiki work is gone from the reading path; (b) parser output is plain data that can be cached, diffed by key and searched without touching the DOM; (c) every block has a stable index, so outline jumps, search jumps and hydration do not query a 40k-node tree. The same parser owns local-image URL rewriting so a resolved image URL is part of the block HTML fingerprint and participates in normal block reconciliation.

Frontmatter is stripped before parsing and excluded from stats. Block types are normalised to `heading | paragraph | code | blockquote | list | table | math | hr | other`; every top-level token is exactly one block (no merging), `id` is `v2-b-<index>` and the `h1…h6` element inside a heading block carries `id="v2-h-<headingIndex>"`.

### 2. Blocks are the unit of reconciliation and virtualization

`Reader` renders only the page shell and `BlockList`. `BlockList` is `React.memo`ed and maps each block to a single wrapper with `dangerouslySetInnerHTML`; the blocks are keyed by document, id and an FNV-1a fingerprint of the HTML so that a streaming edit replaces only changed block DOM nodes, and stale hydration markers can never attach to a new HTML string.

`content-visibility: auto` lets Chromium skip rendering work for offscreen blocks while keeping the real DOM intact. `contain-intrinsic-size: auto <estimate>` supplies a height before first layout and remembers the real size afterwards.

CSS supplies type-based baseline estimates (56 px heading, 240 px code, 96 px math, 220 px table, 120 px list, 120 px blockquote, 40 px hr, 60 px default). On top of that, `BlockList` calls `estimateBlockHeight(block, metrics)` for every block and applies the result inline as `contain-intrinsic-size: auto <n>px`. On the 436,764 B fixture the initial estimated `scrollHeight` is ≈228.8k px against ≈223.5k px actual (about +2.4%), so the scrollbar and progress start close to their final position. The estimate is derived from the live font size, line height and column width (pane width capped by `contentWidth`, minus gutters) plus block content: heading level and text length, code line count, list item count, table row count, paragraph text length. The CSS type values remain the base/fallback (and the print stylesheet disables `content-visibility` so every block renders). This keeps the scrollbar and progress ratio much closer to the truth while content-visibility measures blocks on demand; it is still an estimate, so jumps re-check once. Compared with a JS windowed list this removes window math from the scroll path, keeps native Ctrl+F/selection behaviour, and avoids blank rows; the cost is that very large scrollbar jumps may land approximately until the browser has measured the destination. Outline and search jumps therefore re-check the landing once after `scrollend`/a 520 ms timer and nudge once if the user has not taken over scrolling.

### 3. Lazy, time-sliced hydration with visible placeholders

The initial open pays for parsing and creating lightweight HTML strings, not for 194 KaTeX trees or 40 highlight.js token trees. An IntersectionObserver with a 600 px overscan only reports which blocks are near; it does not hydrate inline.

- **Queue, screen-first.** Intersecting blocks are appended to a queue with their distance outside the viewport; blocks already on screen (gap 0) sort ahead of the 600 px buffer.
- **Wait for user scroll idle.** If user scroll intent happened within the last `HYDRATE_IDLE_MS = 380` ms, the flush waits for the idle window; otherwise a `setTimeout(0)` pump starts. Only user input bumps that timestamp: the `wheel` and `touchstart` listeners on the scroller, a `pointerdown` listener (scrollbar drag), and the jump-cancel navigation keys in the keydown handler. Plain `scroll` events from content-visibility measurement, scroll anchoring or programmatic `scrollTo` do not defer hydration; otherwise hydration-induced layout shifts would feed their own scroll events and starve the pump. A short pause between wheel flicks therefore does not count as idle, and any pump that wakes while the user is still inputting re-schedules itself.
- **Re-sort, then slice the work.** On the first pump after a gesture, one layout pass re-sorts the queue by live distance from the viewport (blocks queued earlier may now be far offscreen), so what is on screen when the user stops hydrates in the first slices. `pumpHydration` then drains the queue for at most `HYDRATE_BUDGET_MS = 5` ms per slice, with at most one math/code-bearing block (`item.heavy`) per slice so a heavy block's style/layout never stacks with a second batch; plain blocks can fill the remaining budget. It yields with another `setTimeout(0)` if work remains, then refreshes the progress bar. A static open therefore starts hydrating immediately, while a fast scroll keeps the main thread free and catches up once scrolling stops.

`hydrateBlock(el, block)` is idempotent (`isBlockHydrated` checks a marker). It renders KaTeX for math placeholders and highlight.js (core + registered common languages) inside code blocks, adds a language label and copy button, and catches every error so a bad formula or language can never throw into React render. Unknown code languages stay plain. On a KaTeX parse error it retries after two safe repairs (prime double-superscripts and raw underscores inside `\text{…}`), then falls back to raw TeX. Observers are torn down and the queue cleared on reparse/unmount.

KaTeX is pinned to **0.18.7**, the version whose CSS the DSH host page loads. The 0.16 bundle emitted `.base`/`.sizing` HTML while the host 0.18.7 stylesheet styles `.katex-base`/`.katex-sizing`, so scripts silently rendered at 1em; matching versions restores the normal 0.7em script size, fractions and stacked sub/superscripts. Inline math is shrink-to-fit with `overflow-x: visible` by default; after hydration a batched rAF reads `scrollWidth/clientWidth` for all newly rendered inline formulas, then adds `.is-wide` only when the overhang exceeds 6px (one read pass, one write pass, outside the hydration slices). `refreshMathFit(root)` repeats this after pane/font/width changes. Short formulas get no scrollbar; long inline and block formulas scroll horizontally.

Why 600 px: it is roughly one screen of headroom, so typography is ready before it scrolls into view, while far-away blocks stay unhydrated for the whole first open. Deferring to idle plus ≤5 ms slices (one heavy block at most) means even near-viewport hydration cannot create one long task right after a scroll burst.

### 4. Scroll path: refs and rAF only

```
scroll (passive) ──► scheduleProgress() ──► one rAF ──► progressFill.style.transform = "scaleX(ratio)"
                                                      └─► aria-valuenow only when the integer changes
```

There is no `setState` in the scroll handler. `activeId` comes from a second IntersectionObserver with `rootMargin: -8% 0px -82% 0px`. Its callback keeps a live Map of the headings currently inside that 8–18% band; only when the set changes does it read rects for those few candidates (normally 1–3), pick the top-most and call `setActiveId` with a functional updater that returns the previous value unless the id changed. While an outline/search jump animation is running, the heading chosen at click time stays locked active; wheel, touch or navigation keys clear the lock so the observer resumes. The outline list is fixed-position chrome, so that sparse state change cannot reflow the article. All timers, rAF handles, listeners and observer instances are owned by effects and cleaned up on unmount or document switch. Search input updates, panel toggles, setting changes and toasts are the only other React state.

### 5. Fixed portals, never sticky

`.v2-progress`, `.v2-dock`, `.v2-panel` and `.v2-toast` are rendered with `createPortal(…, document.body)`. They are `position: fixed` siblings of the host app and are not descendants of the scroller, so they cannot participate in its layout. The `.v2-dock` is now the top toolbar: a 46px bar fixed to the pane's top edge (`--v2-pane-top`, same left/width as the pane), showing the current title, Outline / Search / Theme / Settings and A− / A+ controls. `.v2-reader` reserves 52px top padding for it, the progress line sits at its bottom edge, and panels open at +60px; no `sticky` element or scroll listener is involved. Narrow pane widths switch to icon-only (`is-compact`, < 600px) and hide the title (`is-narrow`, < 430px). Theme variables from `buildCssVars(settings)` and the reader's own measured scroller box (`--v2-pane-left/top/width/right`, updated on mount, scroller resize and window resize) are applied inline to that instance's `.v2-reader` and every portal root. Nothing is written to shared `<html>`: DSH can mount several readers at once (a split right sidebar or floating previews), and a document-wide custom property would let the last resolver overwrite the other pane's toolbar/panel/progress geometry and theme. `data-v2-theme` remains the CSS fallback. A pane with no measurable box (hidden/not laid out) renders no chrome until its ResizeObserver reports a real box. `scripts/check.mjs` fails the build check if `position: sticky` appears anywhere, if the chrome lacks `position: fixed`, if the block rule loses `content-visibility`, or if chrome variables are written back to shared documentElement styles.

Each reader and its portalled chrome roots also carry a stable `data-v2-instance` id. This id drives multi-reader interaction routing: the last pane to receive a pointer/focus interaction (or open a panel) becomes the active reader for `Ctrl/⌘+F`, `/` and `Escape`; a key event targeted inside another reader instance is ignored; and the Escape focus restore looks up the dock button with the same instance id. In a split view, closing a panel with Escape or returning focus therefore cannot close the other pane's panel or jump focus into the other toolbar. A single mounted reader is always the active instance, so single-pane behaviour is unchanged.

**Host-safe layering (2.0.5).** All reader chrome uses the tokens `--v2-z-dock: 62`, `--v2-z-progress: 62`, `--v2-z-panel: 63`, `--v2-z-toast: 64`, `--v2-z-quote: 64`. DSH 0.4.0-rc.1 has no shared z-index scale; the relevant root levels are rightbar content/floats at 60, a DockKit drag gesture shield at 61, `app-cast` at 65, DockKit menus/drawer at 70/71, settings/modal overlays at 1000, and portalled host menus/tooltips/toasts at 1100. Keeping reader chrome inside 62–64 puts it above its own pane content while every host overlay covers it — in particular the settings modal's `.AnXs9G_overlay` at 1000 hides the toolbar, progress line and quote pill, and they become interactive again when it closes. `scripts/check.mjs` rejects raising any reader z-index to 65 or above.

**Collapse/expand visibility.** A host sidebar collapse can hide a mounted reader without unmounting it and without changing its size: DSH translates the pane off-screen, sets `visibility: hidden`, `inert` and `aria-hidden` on an ancestor, while the scroller rect keeps its old width/height. ResizeObserver alone therefore misses both collapse and re-expand. The measurement effect now gates on `isPaneVisible(scroller)` (positive size, visible computed display/visibility, no inert/aria-hidden ancestor, intersects the viewport), and re-runs on ResizeObserver, window resize, an IntersectionObserver on the scroller (viewport crossing/position change), and a MutationObserver on the scroller and its ancestors (`style`, `class`, `hidden`, `inert`, `aria-hidden`, sidebar/dockkit layout data attributes). A trigger that changes the box or while the pane is hidden starts a bounded rAF follow window (1500 ms maximum, stopping after six stable frames) so a transform-only opening transition is tracked to its final position; it never runs during scrolling. When the pane becomes hidden, `paneBox` is zeroed, all chrome unmounts, active-reader ownership is cleared and keyboard handlers ignore the reader. Re-entering the viewport restores the chrome at the measured box and reclaims active ownership. The global keydown handler also yields to open host overlays (`[aria-modal="true"]`, `[role="menu"]`, `[data-menu-popup]`, `[data-shortcut-modal]`, `#root[inert]`), so Escape/Ctrl+F/`/` are never stolen from settings or host menus.

### 5.1 Selection quote into the composer

The session-scoped `sidebar.right.tab.document` slot passes the standard `inputActions` prop to `Reader`. The reader adds only the selection surface: after a reader selection finishes (pointerup, selectionchange, keyup or programmatic change), it measures the range and portals a fixed `.v2-quote-action` pill to `document.body` (`data-v2-quote-action`, z-index 64, same instance theme scope). The pill is shown only when the selection is non-empty and both endpoints are inside this instance's `.v2-blocks`; selections starting/ending on buttons, copy controls or code-language labels are rejected. It positions relative to the endpoint rects and pane/viewport (forward: below the last line, right-aligned; backward: above the first line, left-aligned, flipping when space is short). It hides on Escape, outside pointerdown, scroll, resize, pane collapse, empty document or document switch.

On click the selection is re-read live (so a streaming reparse or focus change cannot quote stale text) and passed to `inputActions.insertQuote(text)` — the same host API used by DSH's native chat selection action. That inserts a native Lexical QuoteNode, preserves the existing draft, focuses the composer, supports one-step undo and serializes lines as `> …` on send. The reader never writes composer DOM and never uses `execCommand`/`setDraft`; on `true` it clears the selection and hides the pill, on `false` it keeps both and shows a toast. Quotes use the visible plain text selected in the article (line breaks and code indentation retained; bold/italic/links/math markup are not reconstructed into Markdown). The feature is feature-detected: without `props.inputActions.insertQuote` the pill is never shown.

### 6. Search over the plain-text projection

`parseDocument` returns a `text` string per block (visible prose, raw TeX for math, raw code for code blocks; never HTML or link destinations). `findMatches(blocks, query)` is literal (regex characters are not special), case-insensitive, non-overlapping and per block; each match reports `blockIndex/start/end/text/snippet` against that `text`. The UI counts all matches, but renders at most 60 result rows as a DOM guard, and jump/flash uses the block wrapper. There is intentionally no inline range highlighting in v2; it would mean touching the DOM inside blocks that `content-visibility` and hydration own.

### 7. Settings and theming

`settings.js` is a pure, import-side-effect-free module so Node can unit-check it. Four palettes (paper, sepia, light, dark) are plain token objects; `buildCssVars` maps them plus font size, line height, content width and font stacks onto `--v2-*` custom properties. Body text, muted text, links, accent buttons and code text are checked at ≥ 4.5:1 WCAG AA contrast. `normalizeSettings` clamps/falls back; `loadSettings`/`saveSettings` are localStorage-safe and tolerate corrupt JSON or throwing storage. Persisted settings live in `localStorage` under `dsh.bmr.v2.settings`.

## Modules

| File | Responsibility |
| --- | --- |
| `src/index.js` | Host marker plugin (name + no-op `apply`). No runtime code. |
| `src/client/index.jsx` | Client entry: registers the `md/markdown` document preview and the `sidebar.right.tab.document` slot, exports `Reader`. |
| `src/client/parser.js` | `parseDocument` / `findMatches` — markdown-it, math/code placeholders, headings, stats, search projection. |
| `src/client/images.js` | Local image destination resolver — document-relative joining, URL decoding, and the authenticated `/api/file` route URL (plus alt fallback classification). |
| `src/client/hydrate.js` | `hydrateBlock` / `isBlockHydrated` — KaTeX (0.18.7), highlight.js, copy button, tolerant TeX repair, batched inline math fit, error containment. |
| `src/client/Reader.jsx` | Document shell, parse scheduling, pane visibility/geometry tracking, observers, scroll/jump/search/keyboard state, selection quote state, portals for progress. |
| `src/client/ui.jsx` | Fixed portal chrome: `FloatingDock` (the top toolbar), `OutlinePanel`, `SearchPanel`, `SettingsPanel`, `Toast`, `QuoteAction`. |
| `src/client/settings.js` | Themes, defaults, fonts, clamping, localStorage persistence, `buildCssVars`. |
| `src/client/icons.jsx` | Hand-drawn 24 px inline SVG icon set (no icon dependency). |
| `src/client/styles.css` | Article typography, themes via CSS variables, block virtualization, fixed chrome, responsive + reduced motion. |
| `scripts/build.mjs` | esbuild: host `lib/index.js` and wrapped CJS client `lib/client.js` (CSS embedded in `meta()`). |
| `scripts/check.mjs` | Dependency-free checks (this document's "Verification" list). |

## Verification

`node scripts/check.mjs` (Node 24, no test framework) covers: manifest/exports/`files` coverage, `cordis.patch.yml`, built artifacts, `vm.Script` syntax of the client bundle, vm-sandbox registration of `window.__ModuleLoader__` with the embedded stylesheet, ESM import + exports of `lib/index.js`, staleness of builds, forbidden host references/imports and bundle externals, CSS guards (no sticky, `content-visibility`, per-type baseline estimates, fixed chrome, host-safe z-index band, class contract, reduced motion), reader wiring (file-resource image context, instance-scoped chrome variables, hidden/offscreen/visibility tracking, multi-instance keyboard routing, quote action via `inputActions.insertQuote`, content-aware `estimateBlockHeight` / inline `containIntrinsicSize`, and `window.__V2_BENCH__` telemetry), docs UTF-8/structure integrity, parser assertions on inline fixtures and the 436 KB `long-doc.md` fixture (163 headings / 40 code / 194 math placeholders), local-image resolution (relative / parent / percent-encoded / CJK paths, both URL bases, remote/data pass-through, unresolved alt fallback, cache separation), `findMatches`, stats, `settings.js` defaults/themes/contrast/persistence, README/DESIGN link integrity and the icon.

Runtime evidence (isolated DSH Web :59650 + headless Edge 159, 1440×900, 3 reps / 18 runs, 436,764 B fixture, 0 page errors; raw results `bench/out/final-6FBFDF46/`) is collected under `bench/`; [BENCHMARKS.md](BENCHMARKS.md) has the full tables, functional results and caveats. Final frozen-build numbers: soft open **497 ms wall / 171 ms to reader / 462 ms settled**; cold full reload **1,130 ms wall including host boot**, 795.5 ms to reader + 163 headings, 1,089 ms settled; 5 s native wheel rAF p99 medians **12.5 ms** burst / **12.5 ms** rapid / **16.7 ms** outline-burst / **15.5 ms** outline-rapid, single-run max ≤ 22.5 ms, **zero >50 ms frames, zero Long Tasks, zero LoAF** across 12 wheel runs; reader DOM **3,003 nodes** (3,340–3,548 hydrated) vs ~40k in v1; **42–48 layouts** during 5 s of wheel (`content-visibility` reveals) — the SPEC's ≤8 target is not met, and ablations disabling CV were worse (9–10 long tasks, p99 ~66 ms), so CV auto remains on; hydration adds 0 during scroll and 11–17 small slices after stop; initial `scrollHeight` 228,848 px vs 84,330 px without per-block estimates. Known gaps: cold open >600 ms with full host boot; outline-open burst p99 16.7 ms is marginally above the <16 ms stretch target; layouts above target. The checks in this repository are deliberately static + pure-function; browser behaviour is verified by that harness rather than pretended here. For that harness the Reader exposes read-only `window.__V2_BENCH__` telemetry (hydration queue / slice timings, progress writes, scroll events) and removes it on unmount.

## Known limits

- Scope is a fast, polished **reader**: outline, search-and-jump, themes, typography, lazy math and code highlighting. v1's annotations, in-document text highlights, selection-to-Agent, custom fonts/themes and current-section label are not part of v2.
- Local Markdown images depend on the host `file` resource reporting `absolutePath` and on an `http(s)` or `dsh-app://app/` page base. Relative paths join that directory; query/fragment suffixes are ignored; unresolved local paths show alt text until metadata arrives. HTTP(S)/data images stay browser-loaded, and the reader never reads files itself. Browser load failures after URL resolution still fall back to the browser's normal image presentation (the target lecture's two relative figures were verified through the authenticated route).
- Math and code are placeholders until hydrated; without `IntersectionObserver` they are not rendered (DSH Web is Chromium-based and has it).
- `content-visibility` block heights are estimates until first measurement. They are content-aware (font size, line height, column width, text length, code lines, list items, table rows) so drift is small, but quick jumps into unmeasured regions can still let the scrollbar or progress settle slightly; outline/search jumps are corrected once after settling.
- Search is literal and per block: no regex, no cross-block phrase, no inline highlight. Matches inside code/math raw text count; link destinations and HTML attributes do not.
- Unknown fenced-code languages are left as plain text. Copy depends on `navigator.clipboard`.
- Parsing is still main-thread markdown-it; the 160 ms debounce keeps streaming re-parses rare but a single very large re-parse is synchronous. This is the deliberate trade for no worker/transfer complexity.
- Selection quotes use visible plain text from the reader (line breaks and code indentation retained; Markdown emphasis/link/math markup is not reconstructed). Insertion still uses the host QuoteNode, so composer preview, draft persistence, undo and sent `> …` formatting are native. Selections outside the article blocks, empty selections, or selections starting/ending on code controls are ignored; if composer insertion is rejected the pill stays and a toast reports it.
- Performance gaps measured on the frozen build: cold open (full host boot) ~1.1 s, soft open ~0.5 s; outline-open wheel burst rAF p99 16.7 ms (slightly above the <16 ms stretch target); 42–48 content-visibility layouts during 5 s of fast wheel scrolling (above SPEC's ≤8 target; disabling CV was worse), though there are no >50 ms frames, Long Tasks or LoAF. See [BENCHMARKS.md](BENCHMARKS.md).
- Local-directory installation links the checkout; run `node scripts/build.mjs` after source edits and reload the plugin. No `./locale/*.json` display metadata is exported, so DSH Plugins falls back to the package name and description for the row/icon.
