# Better Markdown Reading v2 · 精读 2

English | [中文](README.zh.md)

> A from-scratch Markdown long-form reader for **DeepSeek Harness (DSH)** document previews: it parses and renders Markdown itself, uses browser-native `content-visibility` virtualization, keeps the scroll path free of React state updates; its fixed top toolbar pins to the pane edge without being sticky or joining the scroll layout.

v2 is not a theme layered on the host renderer. It turns Markdown into top-level blocks with `markdown-it`, renders only lightweight block shells, and defers KaTeX typesetting and highlight.js highlighting until a block approaches the viewport. The goal is simple: **open fast, scroll smoothly, read comfortably**. v1's annotations and Ask-Agent are intentionally out of scope; v2's top toolbar keeps only outline, search, theme, settings and quick font-size controls, and formulas in outline headings are typeset too.

- Current version: **2.0.9** (DSH 0.3.x–0.4.x, verified on 0.4.0-rc.1; `engines.dsh` is `>=0.3.0-rc.1 <0.5.0-0`; 2.0.9 normalizes the chemistry shorthand `\heat` to `\Delta`, fixing `\mathrm` formulas with heat arrows falling back to raw TeX; 2.0.8 fixed outline formulas showing raw TeX and selection quotes losing original LaTeX around formulas)
- License: MIT · zero runtime dependencies (all client dependencies are bundled into `lib/client.js`)
- Architecture notes: [docs/DESIGN.md](docs/DESIGN.md) · implementation contract: [docs/SPEC.md](docs/SPEC.md)

## Highlights

- **Lightweight for long documents.** A 436,764 B benchmark document (163 headings, 40 code blocks, 194 formulas) becomes 878 block wrappers; offscreen blocks skip layout and paint through `content-visibility: auto`. First paint does not run 194 KaTeX renders or highlight.js. In the isolated benchmark the reader DOM is ~3,000 nodes (3,340–3,548 after hydration) against ~40,000 in v1.
- **A clean scroll path.** A passive `scroll` listener schedules one `requestAnimationFrame` that writes the progress fill's `transform` directly — **no React setState**. The active outline heading is updated sparsely by an `IntersectionObserver`. Toolbar, outline, search, settings, toast and progress bar are all `position: fixed` `document.body` portals, so there is no sticky layout over the article.
- **Comfortable typography.** Warm **Paper** by default, plus Sepia, Light and Dark; sans / serif body fonts; font size 14–24 px, line height 1.5–2.2, content width 600–980 px. Every theme passes WCAG AA (≥ 4.5:1) contrast checks for body, muted, link, accent-button and code text.
- **Outline, find and keyboard.** The outline is built from h1–h6 and typesets formulas inside headings with KaTeX when the panel opens. Clicking an entry jumps to and flashes the block. Search is literal, case-insensitive and per block, with Enter / Shift+Enter stepping; `Ctrl/⌘+F`, `/` and `Esc` cover the full keyboard flow.
- **Anchors and in-document contents.** Pure empty `<a id="s1"></a>` / `<a name="s1"></a>` anchors commonly emitted by Markdown exports become zero-height invisible jump targets instead of showing as literal `<a id="s2"></a>` text. A contents link such as `[1 文献卡片](#s1)` scrolls smoothly inside the current reader and flashes its destination section instead of opening a new tab. These anchors stay subject to the HTML safety boundary.
- **Quote selections into the chat.** Selecting text with the mouse in the article shows a compact “Quote text” pill beside the selection. Clicking it inserts the selection into the current session's composer through the host's native `inputActions.insertQuote` and QuoteNode — preserving the existing draft, undoing in one step and serializing as `> …` on send. Formulas inside the selection are restored from their `data-v2-tex` source as `$…$` inline / `$$…$$` display TeX instead of KaTeX's typeset glyph text (including cross-paragraph, list, blockquote and table selections; a selection edge inside a formula widens to the whole formula). The reader never rewrites the document or writes into the composer DOM.
- **Streaming-friendly.** Updates are coalesced by a 160 ms trailing debounce (420 ms max wait); the previous blocks stay on screen while a reparse is pending, so there is no blank flicker. Unchanged text is never parsed again.
- **Math and code on demand.** `$…$`, `$$…$$`, `\(…\)`, `\[…\]`, Typora-style multi-line `$ … $` blocks and `\begin{equation}`/`align` environments, plus code blocks, are queued only once their block enters the 600 px overscan band; KaTeX / highlight.js hydration starts after user scrolling pauses for about 380 ms and runs in ≤5 ms slices (in-viewport blocks before the overscan buffer, at most one math/code-bearing block per slice), with a language label and one-click copy (including a legacy fallback). Unknown languages stay plain, bad formulas fall back to raw TeX, and hydration never throws into React render.
- **Safe and quiet.** `html: false` (only pure empty `<a id/name="…"></a>` anchors are recognized; every other raw HTML tag is escaped), external links get `target="_blank" rel="noreferrer noopener"`, images are lazy. The plugin makes no network requests of its own, has no telemetry, and never reads or writes source files directly. Local images load only through the host's authenticated `/api/file` route; HTTP(S) images still load directly from the browser. Only reading preferences are stored in `localStorage`.

## Install

### Install the local directory in DSH

1. Get this project directory (for example `D:\dsh_reading_v2`). The repository already contains the built `lib/index.js` and `lib/client.js`; if you changed sources, rebuild first with `node scripts/build.mjs`.
2. Open DSH's **Plugins** page, choose **Add plugin**, and select this local directory.
3. Confirm that the bundle row and the `better-markdown-reading-v2` plugin row are both enabled (if the viewer list still shows the built-in Markdown, check this row).
4. Open any `.md` or `.markdown` file in the right preview. It should render in **精读 2**. The preview's viewer menu can switch between 精读 2 and the built-in Markdown.

> A local-directory install links the checkout: after source edits run `node scripts/build.mjs`, then reload the plugin or refresh the DSH page. Editing `lib/` alone does not update an already open page. No runtime dependency install is needed inside the project before adding it.

### Build and check from source

Requires Node.js 20+ (the checks are verified on Node 24) and npm (or pnpm).

```sh
npm install                      # devDependencies for build + checks only
node scripts/build.mjs           # writes lib/index.js + lib/client.js (CSS embedded)
node scripts/check.mjs           # dependency-free self-checks (no test framework)
node scripts/build.mjs --watch   # rebuild on source changes
```

`npm run build`, `npm run build:watch`, `npm run check` / `npm test` work too. No `node_modules` is needed at runtime: `lib/client.js` bundles markdown-it, KaTeX, highlight.js (core + registered languages) and the stylesheet; React / ReactDOM use host-provided externals, and there are no `@deepseek-ai/*` runtime imports.

## Features

### Reading, typography and themes

- **Four reading themes**, all driven by CSS custom properties: **Paper** (`paper`, warm paper), **Sepia** (`sepia`), **Light** (`light`) and **Dark** (`dark`). The toolbar's theme button cycles through them in that order; the settings panel lets you pick directly.
- **Top toolbar:** pinned to the reading pane's top edge (below the host tabs/path bar, via `--v2-pane-top`) rather than scrolling with the article. It shows the document title on the left and Outline / Search / Theme / Settings plus A− / A+ font-size controls on the right. It is a fixed portal, not a sticky element; it adapts to pane width (icons only below 600 px, title hidden below 430 px). Each reader instance owns its own pane box and theme tokens, so splitting the right sidebar into two panes (or opening floating previews alongside each other) gives every pane its own toolbar, progress bar and panels instead of stacking them on one pane. Reader chrome uses the host-safe layer band (62–64): above rightbar content/floats but below `app-cast` (65), DockKit menus (70/71), the settings modal (1000) and host menus/toasts (1100). Collapsing the right sidebar hides all reader chrome; expanding it restores the aligned toolbar, progress bar and panels.
- **Selection quote:** selecting text in the article (mouse or keyboard) shows an icon + “Quote text” pill near the selection. Clicking inserts a native quote through the host's public API; the pill only accepts non-empty selections whose endpoints are inside this pane's `.v2-blocks` and uses visible prose with line breaks and code indentation retained. Formula placeholders are swapped for their original `data-v2-tex` as `$…$` inline / `$$…$$` display Markdown (display formulas stay standalone blocks, selection edges inside a formula widen to the whole formula, code spans/fences stay literal). The pill disappears on collapse, `Esc`, outside click, scroll or layout loss. If the composer cannot accept insertions, the selection and pill stay and a toast explains the failure.
- **Tunable typography:** body font size 14–24 px, line height 1.5–2.2, content width 600–980 px in 20 px steps, sans / serif body font. **Reset to defaults** returns to 17 px / 1.8 / 760 / sans.
- **Remembered:** settings live in the current browser profile's `localStorage` (key `dsh.bmr.v2.settings`) and follow you across documents and sessions. Missing storage, quota errors or corrupt JSON fall back to defaults safely (and a failed save is surfaced as a toast).
- **Editorial hero:** the title comes from the document address (falling back to the first heading), followed by estimated words, reading minutes and heading count; a “Streaming…” badge appears while content is incomplete; the footer shows the end mark.
- **Empty state:** empty or frontmatter-only documents show “No content” and no dock. UI copy is automatically zh (when `navigator.language` starts with `zh`) or en.
- **Responsive:** content measure is `min(100%, var(--v2-content-width))`; comfortable at 1440×900 and in a ~600 px sidebar. Floating chrome anchors to each reader's measured pane box (`--v2-pane-left/width/right`), never blindly to the window.
- **Accessibility:** the progress bar has `role="progressbar"` and an `aria-valuenow` updated only when the integer percent changes; panels are `role="dialog"` with `aria-label`; toolbar buttons expose `aria-expanded` / `aria-pressed`; toast is `role="status"`; `prefers-reduced-motion` turns jumps instant and `:focus-visible` is styled.
- **Markdown coverage:** GFM tables, strikethrough, read-only task-list checkboxes, h1–h6, paragraphs, blockquotes, ordered / unordered / nested lists, horizontal rules, inline code, images, links, bold / italic and linkify autolinks. Local relative images resolve against the current document's directory (`images/fig.png`, `../shared/fig.png`), and local absolute paths plus HTTP(S)/data images also work. Pure empty `<a id/name>` anchors — standalone, directly after a list, multiple on one line, or embedded in headings/paragraphs — render as invisible targets, and `[text](#anchor)` links scroll inside the current reader. YAML frontmatter is stripped and excluded from the body and stats. Raw HTML other than pure empty anchors is escaped and shown as text.

### Math and code blocks

- **Math (KaTeX):** formulas become placeholders at parse time (`data-v2-tex` carries the raw TeX; a block's `text` includes raw TeX so find can hit it). `katex.render` runs only when the block is within 600 px of the viewport, producing HTML plus an `aria-label` with the source TeX; opening the outline calls `hydrateMath` on its panel so math in headings is typeset without going through the article scroll observer. Supported input: inline `$…$` and `\(…\)` (including padded `$ x $`); block `$$…$$`, `\[…\]`, Typora-style multi-line `$ … $` (opening `$` alone or `$  formula`, closing `$`), and bare `\begin{equation}` / `\begin{align}` / `\begin{gather}` / `\begin{alignat}` / `align*` environments (`multline` maps to `gathered`, `eqnarray` to `aligned`). Inline `$$…$$`, wrapped block formulas and escaped dollars are supported; currency-like `$5` or `$x$2` stays plain text. KaTeX is pinned to **0.18.7**, matching the KaTeX CSS that the host page loads, so scripts, fractions and stacked forms like `\varphi_1^{\circ\prime}` use the real script sizing (0.16 HTML against 0.18 host CSS classes had inflated scripts to 1em); re-check versions when upgrading the host.
- **Math overflow:** inline formulas default to `overflow-x: visible`, so short formulas no longer get scrollbars; only formulas measured more than 6 px wider than the line get `.is-wide` and their own horizontal scroll. Widths are read in one batched rAF pass and written together (outside the 5 ms hydration slices), and re-evaluated after pane, font-size or content-width changes; block formulas keep horizontal scrolling.
- **Chemistry and units (mhchem):** the KaTeX mhchem extension is loaded, so `\ce{H2O + CO2 -> H2CO3}` and `\pu{123 kJ mol-1}` work. Slightly malformed TeX common in notes gets a tolerant retry (`F^-'` → `F^{-'}` form; `\text{PbI_2}` → `\text{PbI\_2}`). Compatibility macros cover `\label` / `\eqref` / `\ref` / `\nonumber` / `\notag` / `\bm` / `\degree` (no cross-formula numbering index). The undefined chemistry shorthand `\heat` is normalized to standard `\Delta` (heating arrow, e.g. `\xrightarrow{\heat}` → `\xrightarrow{\Delta}`) both when rendering and when quoting, so a single shorthand no longer forces a `\mathrm` formula to fall back to raw TeX. Anything still unparseable falls back to raw TeX.
- **Code (highlight.js core):** registered languages are javascript, typescript, python, json, bash/shell, xml/html, css, markdown, cpp, c, java, go, rust, sql, yaml and diff, plus common aliases (`js`, `ts`, `sh`, `py`, `yml`…). Unknown languages stay plain. The language label and Copy button are added at hydration time.
- **Lazy hydration:** the observe band is 600 px outside the viewport. The observer only queues matching blocks by distance from the viewport (in-viewport first); about 380 ms after scrolling pauses the queue is re-sorted against the live viewport (blocks queued earlier in a gesture may now be offscreen), then `hydrateBlock` runs in ≤5 ms slices with at most one math/code-bearing block per slice (plain blocks can fill the remaining budget). Only user scroll input (wheel / touch / scrollbar drag / paging keys) resets the idle timer; `scroll` events from content-visibility measurement, scroll anchoring or programmatic scrolling do not pause hydration. Hydration pauses during user input and catches up when it settles; a static open starts immediately. Each block hydrates at most once (`isBlockHydrated` is idempotent). Per-node `try/catch` contains failures: a bad formula falls back to raw TeX, code falls back to unhighlighted text.
- **Copy:** clicking Copy copies the raw source (not highlighted HTML); on success the button shows `Copied` with `is-copied` for about 1.4 s. `navigator.clipboard` is preferred, with a hidden-`textarea` + `execCommand('copy')` fallback. The language label is the canonical lower-case language name (aliases resolve to the real grammar).
- **Nothing is pre-rendered:** parser output never contains KaTeX DOM or `hljs` markup; they only appear once a block approaches the viewport.

### Outline and reading stats

- The outline is generated from h1–h6 with per-level indentation (`v2-outline-level-1…6`). Heading formulas are carried in `headings[].html` as inert placeholders (formatting / links are flattened to escaped text so outline buttons never nest links) and typeset with KaTeX through `hydrateMath` when the panel opens. Clicking an entry scrolls to and flashes its block, marks that heading active immediately, and closes the outline.
- The active heading is maintained by a separate `IntersectionObserver` (root margin `-8% 0px -82% 0px`, top-most intersecting heading wins), and **only calls setState when the id really changes**. It keeps tracking while the panel is closed, so reopening starts at the current entry. During a jump the target stays active; wheel, touch or paging keys release the lock.
- With no headings, the panel says “No headings in this document” instead of rendering an empty list; empty queries and no-match states have their own hints.
- Stats formula: `units = words + cjk`; `words` are ASCII letter runs (in-word apostrophes such as `don't` join; digits, hyphens and punctuation split); `cjk` counts CJK unified ideographs (one per character); `minutes = max(1, ceil(cjk / 350 + words / 220))`. Stats cover visible prose only (headings, paragraphs, lists, tables, blockquotes, inline code); they **exclude** frontmatter, fenced code, block math, inline TeX and image alt text.

### Find in document

- `Ctrl/⌘+F` or `/` opens and focuses the find panel. `/` only works when not typing (it never hijacks the chat box, terminal, etc.); `Ctrl/⌘+F` is not stolen while typing in other host inputs either.
- Search as you type: `findMatches(blocks, query)` scans each block's plain text **literally, case-insensitively, non-overlapping, left to right**; surrounding whitespace in the query is trimmed; an empty query returns nothing. Regex metacharacters (`.`, `+`, `(`, `$`…) are ordinary characters, and CJK works.
- Code text and raw TeX are searchable; Markdown link destinations and HTML attributes are not. Matches never span blocks.
- The panel counts every match; the result list renders at most the first 60 rows as a DOM guard, while Enter / next still steps through all matches. Typing a new query jumps to its first match.
- `Esc` closes the panel and returns focus to the toolbar button; clicking outside also closes it. In a split view, shortcuts and `Esc` target only the focused (or most recently used) reading pane, and focus returns to that pane's toolbar button.

### Settings panel

- Theme cards (4), font-size, line-height and content-width sliders, body-font segmented control and Reset to defaults.
- Every change applies immediately (`buildCssVars` produces `--v2-*` variables scoped inline to that instance's `.v2-reader` and each portal root, never shared via `<html>`) and is written to `localStorage`; if writing fails, a toast says so rather than pretending success. With a split view, changing the theme in one pane does not repaint the other pane.

## Keyboard and mouse

| Input | Result |
| --- | --- |
| `Ctrl+F` / `⌘F` | Open and focus document search (from the reader, a panel or the toolbar; never from another host input) |
| `/` | Open search when not typing in an input |
| `Enter` / `Shift+Enter` (in the search input) | Next / previous match, scrolling to it and flashing the block |
| `Esc` | Close the open panel in the current reading pane; focus returns to that pane's matching toolbar button. With no panel open, Escape is left to the host (e.g. closes the preview) |
| Mouse selection in the article | Show the “Quote text” pill; clicking inserts the quote into the current chat composer, `Esc` or clicking elsewhere cancels |
| Toolbar buttons: Outline / Search / Theme / Settings / A−, A+ | Toggle panels, cycle the theme, open settings or adjust font size |
| Click an outline item | Jump to that block, flash it for about 1.2 s and close the outline; smooth scroll is reduced-motion aware |
| Click a search result | Jump to and flash that block; the search panel stays open for further Enter stepping |
| Click outside a panel | Close it |
| Click `Copy` in a code block | Copy raw code; the button briefly shows `Copied` |

## Performance design

The full rationale is in [docs/DESIGN.md](docs/DESIGN.md). In short:

1. **Parse once.** Settled text is parsed immediately in `useLayoutEffect`; streaming updates use a 160 ms trailing debounce with a 420 ms max wait; identical text returns the parser cache, and the Reader skips unchanged text; one markdown-it instance is reused globally.
2. **Blocks are the virtualization unit.** Each top-level Markdown block becomes one `.v2-block` wrapper holding a parsed HTML string, with `content-visibility: auto` and `contain-intrinsic-size: auto <estimate>`. CSS supplies type-based baseline estimates (heading 56 / code 240 / math 96 / table 220 / list 120 / blockquote 120 / hr 40 px); the Reader then computes a content-aware estimate per block from the current font size, line height, column width and block content (text length, code lines, list items, table rows) with `estimateBlockHeight()` and applies it inline, so the scrollbar and progress move less before first measurement. On the 436 KB benchmark document these estimates give an initial `scrollHeight` of ≈228.8k px vs ≈223.5k px actual (≈ +2.4%), far closer than type-only estimates. The browser itself skips layout, paint and hit-testing for offscreen blocks — no JS windowing math, no recycling blanks.
3. **Hydrate on demand, in slices.** An `IntersectionObserver` rooted at the host scroller with `rootMargin: 600px 0px` only queues blocks near the viewport. About 380 ms after user scrolling pauses (immediately on a static open) the queue is re-sorted by live viewport distance and `hydrateBlock` runs in ≤5 ms time slices, at most one math/code-bearing block per slice, in-viewport blocks first and the overscan buffer after; only user scroll input (wheel / touch / scrollbar drag / paging keys) resets the idle timer, hydration pauses during user input, and `scroll` events from layout measurement, anchoring or programmatic scrolling do not defer it. The 194 formulas and 40 code blocks far from the first screen stay lightweight placeholders.
4. **Zero React state on scroll.** Passive `scroll` → rAF → direct `progressFill.style.transform` write; `aria-valuenow` changes only when the integer percent changes; no sticky element (the top toolbar is a fixed portal) and no layout read in the scroll handler.
5. **Sparse active-heading commits.** A separate `IntersectionObserver` calls a functional `setActiveId` that returns the previous id when unchanged, so no render happens; the outline is fixed chrome, so that state change cannot affect article layout.
6. **Chrome never takes space.** Progress, top toolbar, outline / search / settings panels and toast are all `createPortal(…, document.body)` + `position: fixed`; `scripts/check.mjs` rejects any `position: sticky` or a block rule that loses `content-visibility`.
7. **Streaming never blanks.** Previous blocks stay until the debounced reparse commits; document switches clear transient query / flash / panel / timer state without forcing the host scroll position.

### Measured (bench-dev final benchmark)

Environment: isolated DSH Web (:59650) + headless Edge 159, 1440×900, 3 reps (18 runs), 436,764 B long-doc fixture, 0 page errors; frozen build `lib/client.js` 1,149,060 B (sha256 `6fbfdf46…`). Raw results: `bench/out/final-6FBFDF46/`; report: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

| Metric | Final measurement |
| --- | --- |
| Cold open (full reload) | 1,130 ms wall incl. host boot; 795.5 ms to reader + 163 headings; 1,089 ms settled |
| Soft open (host loaded, switch back to document) | 497 ms wall; 171 ms to reader + 163 headings; 462 ms settled |
| 5 s native wheel rAF p99 | burst 12.5 ms / rapid 12.5 ms / outline-open burst 16.7 ms / outline-open rapid 15.5 ms; single-run max ≤ 22.5 ms; 0 frames >50 ms; 0 Long Tasks; 0 LoAF (12 wheel runs) |
| Reader DOM nodes | 3,003 (3,340–3,548 after hydration); ~40,000 in v1 |
| Hydration | 0 additions during scroll; 11–17 small slices after stop (≤5 ms budget, ≤1 heavy block per slice); initial `scrollHeight` 228,848 px (84,330 px without per-block estimates) |
| Layouts during 5 s of wheel | 42–48 (`content-visibility` reveals near the viewport); **SPEC ≤8 target not met**; disabling CV in ablations was worse (9–10 long tasks, p99 66 ms), so CV auto stays; see report |

**Caveats:** cold open >600 ms with full host boot misses the SPEC first-open target; soft open 462–497 ms meets it. Outline-open burst p99 is 16.7 ms median, slightly above the <16 ms stretch target (no Long Tasks, no >50 ms frames). Layout count above ≤8 is the price of keeping `content-visibility: auto` (no Long Tasks, no >50 ms frames). Per-item results and known caveats for the functional pass (open/counts, 194 KaTeX, 40 code + copy, outline, search, theme, settings, keyboard, streaming, hydration) are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md) and are not duplicated here; the 2 initial failures in the 57/59 functional run were confirmed by a 4/4 retest to be test-harness assumptions (small-doc not scrolled to its code/math blocks; programmatic click without user activation), not product defects.

## Architecture

```
content.text
  │  settled: immediate; streaming: 160 ms trailing / 420 ms max wait
  ▼
parseDocument(text) ──► blocks[{ id, index, type, html, text, level?, lang? }]
                        headings[{ id, level, text, html, blockIndex }]
                        stats{ words, cjk, units, minutes }
  ├─► BlockList (React.memo): one .v2-block per block + dangerouslySetInnerHTML
  │      └─ IntersectionObserver (600px overscan) ─► hydrateBlock(el, block)
  │             └─ KaTeX / highlight.js / language label / Copy (once; errors contained)
  ├─► headings ─► OutlinePanel (fixed portal) ──► hydrateMath (heading math on open)
  ├─► stats ─► .v2-stats; findMatches(blocks, query) ─► SearchPanel + jump/flash
  └─► .v2-progress (fixed portal): passive scroll → rAF → fill.style.transform
```

| Module | Responsibility |
| --- | --- |
| [src/client/parser.js](src/client/parser.js) | `parseDocument` / `findMatches`: markdown-it, frontmatter strip, math/code placeholders, headings, plain-text projection, stats, search |
| [src/client/images.js](src/client/images.js) | Local image destinations: relative paths join the source document's directory and load through the host's `/api/file` route; remote/data images stay untouched |
| [src/client/hydrate.js](src/client/hydrate.js) | `hydrateBlock` / `hydrateMath` / `isBlockHydrated`: KaTeX (article blocks + outline), highlight.js core languages, language label, Copy button, safe fallbacks |
| [src/client/Reader.jsx](src/client/Reader.jsx) | Shell, parse scheduling, both IntersectionObservers, progress rAF, jump/flash, search + keyboard state, progress portal |
| [src/client/ui.jsx](src/client/ui.jsx) | `FloatingDock` (top toolbar), `OutlinePanel`, `SearchPanel`, `SettingsPanel`, `Toast`, `QuoteAction` (all fixed portals) |
| [src/client/settings.js](src/client/settings.js) | Four themes, defaults, clamping, localStorage-safe persistence, `buildCssVars` |
| [src/client/icons.jsx](src/client/icons.jsx) | Hand-drawn 24 px inline SVG icons (including the quote icon); no icon dependency |
| [src/client/vendor-css.js](src/client/vendor-css.js) | highlight.js token colours for hydrated code (theme-aware `--v2-syn-*` variables), injected on demand |
| [src/client/styles.css](src/client/styles.css) | Article typography, themes, `content-visibility`, fixed chrome, responsive + reduced motion |
| [src/client/index.jsx](src/client/index.jsx) | Registers the `md/markdown` document viewer and the `sidebar.right.tab.document` slot; exports `Reader` |
| [src/index.js](src/index.js) | Empty host marker plugin (name + no-op `apply`); no runtime logic |
| [scripts/build.mjs](scripts/build.mjs) | esbuild: host `lib/index.js` and wrapped CJS `lib/client.js` (CSS embedded in `meta()`) |
| [scripts/check.mjs](scripts/check.mjs) | Dependency-free manifest / build / guard / CSS / parser / settings / docs checks |

More rationale, failure modes and “why not X” notes are in [docs/DESIGN.md](docs/DESIGN.md).

## Development and verification

```sh
npm install
node scripts/build.mjs
node scripts/check.mjs
```

`node scripts/check.mjs` targets Node 24. It uses only Node built-ins plus direct ESM imports of `parser.js`, `hydrate.js` and `settings.js` (so run `npm install` first for markdown-it / katex / highlight.js). It checks:

- **Packaging:** `package.json` identity, `exports` targets, `files` coverage, npm scripts, `engines`, `cordis.patch.yml`, `dsh` bundle/client injection, empty runtime dependencies, build freshness;
- **Build artifacts:** `lib/client.js` compiles with `vm.Script`; a `vm` sandbox executes `window.__ModuleLoader__.load` and asserts the module id, factory, `meta()` and that the embedded CSS is byte-identical to `src/client/styles.css`; `lib/index.js` is imported as ESM and its exports asserted; bundle `require` externals are allow-listed;
- **Architecture guards:** a repo-wide scan forbids `MarkdownText` / `dsh-client-ui-primitives` / `Shiki`; the client import allowlist permits only local modules plus react / katex / highlight.js / markdown-it and forbids `@deepseek-ai/*`; zero `position: sticky`; `content-visibility: auto` and the 8 baseline block estimates (including the 0 px anchor block), plus the Reader's content-aware per-block estimates (`estimateBlockHeight` / inline `containIntrinsicSize`); fixed progress / dock / panel / toast; the CSS class contract and reduced motion;
- **Parser:** inline fixtures (block order, ids, heading ids, math/code placeholders, task lists, tables, links/images, escaping, frontmatter, stats formulas, literal search) and the 436 KB fixture (878 blocks, 163 headings, 40 code blocks, 194 math placeholders, 58,153 words / 265 min, 1583 `consensus` / 4198 `the` hits); local-image resolution (relative / parent / percent-encoded / CJK directory / absolute path / both base schemes, remote and data pass-through, unresolved alt fallback, document-directory cache separation) plus the Reader's `useResource → absolutePath → imageContext` wiring; anchors (standalone / directly after a list / multiple on one line / inline in headings and paragraphs / uppercase, single-quoted, self-closing; `onclick`, `href`, `style`, non-empty `<a>` and `<script>` still escaped; inline and fenced code stay literal; hash-only links stay in-reader while external and file links keep `target="_blank"`) plus the Reader's click delegation, 0 px estimate and bare `#` top jump; `findMatches` casing, non-overlap, per-block scope, CJK offsets, original slices, snippets, searchable code/math and unsearchable link destinations; outline heading HTML (formula placeholders, raw HTML escaping, flattened emphasis, no eager KaTeX) and static guards for outline hydration and math-aware quote extraction (`data-v2-tex`, block-clone serialization, formula boundary widening);
- **Settings:** exact `DEFAULT_SETTINGS`, all four themes and required tokens with WCAG AA contrast, `buildCssVars` variables, clamping, localStorage round-trip, corrupt JSON / throwing storage fallbacks;
- **Docs + assets:** required README.zh.md / README.md / DESIGN.md sections and working local links, MIT LICENSE, a self-contained 36×36 icon.svg.

The Reader also exposes read-only `window.__V2_BENCH__` telemetry (hydration queue / slice timings, progress writes, scroll event counts) for the `bench/` harness and devtools; it is removed on unmount.

Browser behaviour (real DSH Web, scroll rAF, layouts, interactions, screenshots, streaming, document switching) is verified by the isolated benchmark harness under `bench/`, not pretended inside `check.mjs`. The harness never touches the live 59723 session. For the multi-pane regression, `bench/scripts/verify-multipane.mjs` builds a fullscreen two-pane layout in the isolated DSH Web and checks both toolbars / progress bars / panels, theme and font-size isolation, reflow after closing a tab or leaving fullscreen, and Escape / focus restore / Ctrl+F instance routing; `--expect=bug` confirms it detects the old overlapping-toolbar defect. `bench/scripts/verify-layers-quote.mjs` additionally covers right-sidebar collapse/expand chrome hiding and alignment, host-settings overlay layering and keyboard yielding, real-mouse selection quoting through the native composer (draft preserved, one-step undo, paragraph breaks) and per-pane pill ownership in a split view.

## Data, privacy and known limits

- **Local only:** the plugin makes no network requests of its own, uses no third-party service or telemetry; document text lives in page memory for parsing and display; reading settings are written only to the current profile's `localStorage` (`dsh.bmr.v2.settings`). The plugin never reads or modifies the source Markdown file directly.
- **Raw HTML never executes:** `html: false` escapes angle brackets and ampersands except for pure empty `<a id/name="…"></a>` anchors. Recognized anchors accept only `id` / `name` attributes, with no `href`, event handler, style or non-empty content, and cannot be used to inject arbitrary elements or attributes. External links open in a new tab with `noopener`; hash-only links are scrolled inside the current reader. Relative and absolute local image paths resolve through the host-provided `absolutePath` and load only via the authenticated `/api/file` route; HTTP(S) and data images follow ordinary browser loading. When document-path metadata has not arrived, a path cannot be resolved, or the transport is unsupported, the image's alt text is shown instead of a broken-image icon. This avoids both guessing relative URLs against the page and disabling local images entirely.
- **No v1 features:** annotations / highlights / selection-to-Agent / inline search highlighting / current-section label / custom themes and fonts are not in v2; the top toolbar only keeps outline, search, theme, settings and quick font-size controls (formula headings in the outline are supported). Outline and search results jump to and flash a block; they do not highlight text ranges inside it.
- **Selection quote scope:** quotes are visible prose from the current reading pane (line breaks and code indentation retained; bold/italic/links markup is not reconstructed). Formula placeholders are restored from `data-v2-tex` as `$…$` inline / `$$…$$` display TeX so the quote carries renderable LaTeX rather than KaTeX glyph text; display formulas stay standalone Markdown blocks, a range edge inside a formula includes the whole formula, and code remains literal. Insertion still goes through the host's native QuoteNode, so composer preview, draft persistence, undo and sent `> …` formatting match native chat quotes. Selections outside the reader's article blocks, empty/whitespace selections, and clicks on code tools or toolbar UI are ignored.
- **Search limits:** literal, per-block, non-overlapping; no regex and no cross-block phrases; link URLs are excluded; only the first 60 rows are rendered (all matches still count and step); no match-in-text highlighting.
- **Performance limits:** cold open with full host boot is ~1.1 s (~0.8 s to reader), soft open ~0.5 s; 5 s of fast wheel scrolling causes 42–48 `content-visibility` layouts (above SPEC's ≤8 target) with no >50 ms frames, Long Tasks or LoAF; disabling CV was worse, so CV auto stays. See [docs/BENCHMARKS.md](docs/BENCHMARKS.md).
- **Lazy rendering limits:** math and code are placeholders until their block enters the 600 px overscan band. Hydration pauses during user scroll input and catches up in ≤5 ms slices (at most one math/code-bearing block per slice) about 380 ms after it stops, so very fast scrolling can keep placeholders on screen until you pause. Without `IntersectionObserver` nothing hydrates (DSH Web is Chromium-based and has it). `content-visibility` heights are per-block estimates until first measurement (derived from font size, line height, column width and content volume — usually close, but still estimates); jumping into unmeasured territory can let the scrollbar or progress settle slightly. Outline/search jumps re-check and correct once after settling.
- **Main-thread parsing:** a single parse is synchronous markdown-it. The 160 ms debounce avoids reparsing per streaming token, but one very large update still costs one parse on the main thread. No Worker.
- **Language and font limits:** only two body fonts and four themes; no custom fonts or backgrounds; unknown code languages stay plain; Copy relies on the clipboard API or the `execCommand` fallback; language label and Copy appear only after hydration. Inline math may wrap across a soft line break inside one paragraph; use a block delimiter for multi-paragraph content.
- **Document types:** only `.md` / `.markdown` are registered; YAML frontmatter is stripped (not shown); no footnotes / table-of-contents directive / mermaid / general raw-HTML pass-through (only pure empty `<a id/name>` anchors become invisible jump targets; every other raw HTML tag is shown as escaped text); math delimiters support `$…$`, `\(…\)`, `$$…$$`, `\[…\]`, Typora-style multi-line `$ … $` blocks and common `\begin{equation}` / `align` environments; whole-document `\begin{document}` LaTeX, `\newcommand` definitions, `\input` and packages beyond mhchem (e.g. physics, siunitx) are not loaded.
- **Install shape:** local-directory installs link the checkout, so rebuild and reload/refresh after source edits. The Plugins bundle row falls back to the package name and `description` because no `./locale/*.json` display metadata is exported; the viewer title is “精读 2”.

## License

[MIT](LICENSE) © 2026 Better Markdown Reading v2 contributors.
