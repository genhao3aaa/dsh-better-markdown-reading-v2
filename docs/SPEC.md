# Better Markdown Reading v2 — build spec (2026-12-24; rev 2.0.9, 2027-01-01)

From-scratch DSH Web client plugin, in `D:\dsh_reading_v2`. Old plugin (v1.0.1) is archived; do not copy its React state machine / sticky toolbar / host MarkdownText.

## Hard performance rules

1. Do NOT import or render the host `MarkdownText` / Shiki / `@deepseek-ai/dsh-client-ui-primitives` (we use our own markdown-it renderer).
2. No `position: sticky` element inside the host scroller. Any persistent chrome (progress bar, top toolbar, panels, toast, quote action) must be `position: fixed` via `createPortal(document.body)`; no layout effect on the scrolled document. The toolbar is fixed to the pane top and reserves space with reader padding; it is not `sticky`. Since v2.0.4, instance-owned chrome variables (`--v2-*` settings tokens and `--v2-pane-*` geometry) are applied inline to each reader's own portal roots instead of shared `<html>`, so split or floating readers do not overwrite each other. Chrome must stay in the host-safe z-index band 62–64 (above rightbar content/floats 60 and gesture shield 61, below app-cast 65, DockKit menus/drawer 70/71, modals 1000 and host menus/toasts 1100), and must unmount/hide when its pane is collapsed, inert, hidden or off-screen.
3. Never call React setState per scroll frame. Scroll progress updates a ref-held transform in rAF; active outline heading uses IntersectionObserver / sparse state changes only.
4. Use browser-native content-visibility virtualization: every top-level block wrapper has `content-visibility: auto; contain-intrinsic-size: auto <estimate>` (CSS). Do not render KaTeX or syntax-highlighted code until the block intersects the viewport (+overscan).
5. Parse only once per settled text; debounce streaming reparse (~160 ms trailing) and avoid re-parsing unchanged text. One markdown-it instance reused.
6. Target on old 436,764 B fixture (`.local/perf/fixtures/long-doc.md` under D:\dsh_bas_work): initial open < 600 ms, 5 s native wheel scroll rAF p99 < 16 ms, no per-heading full-doc layouts, DOM nodes much smaller than old ~40k.

## Project files / ownership

- Lead: `src/client/index.jsx`, build + install + final integration. (`package.json`, `cordis.patch.yml`, `src/index.js`, `scripts/build.mjs` already exist.)
- `parser-dev`: `src/client/parser.js`, `src/client/hydrate.js`, `src/client/vendor-css.js` if needed, `team-v2/parser-report.md`.
- `reader-ui`: `src/client/Reader.jsx`, `src/client/ui.jsx`, `src/client/icons.jsx`, `src/client/settings.js`, `team-v2/reader-ui-report.md`.
- `css-dev`: `src/client/styles.css`, `team-v2/css-report.md`.
- `bench-dev`: `D:\dsh_reading_v2\bench\` (isolated DSH home, launch scripts, CDP wheel bench, screenshots, results), `docs/BENCHMARKS.md`.
- `docs-check`: `scripts/check.mjs`, `README.md`, `README.zh.md`, `docs/DESIGN.md`, `team-v2/docs-check-report.md`.

## Module APIs (must match)

### parser.js
```js
export function parseDocument(text, images?) -> {
  blocks: [{ id, index, type, html, text, level?, lang? }],
  headings: [{ id, level, text, html, blockIndex }],
  stats: { words, cjk, units, minutes },
}
export function findMatches(blocks, query) -> [{ blockIndex, start, end, text }]  // case-insensitive; plain block text
```
- `images` is optional `{ baseUri, documentPath }`. When supplied, local image destinations (relative or absolute file paths) rewrite to `<baseUri>/api/file?path=<encoded absolute path>`; relative paths join the source document's directory, query/fragment suffixes are stripped, URL escapes decoded once, HTTP(S)/data links stay untouched, and an unresolved local image renders its alt text (`<span class="v2-image-fallback">`) instead of a broken `<img>`. The parse cache key includes `baseUri` and `documentPath`. Without `images`, authored `src` values remain unchanged (pure-parser behaviour and existing fixtures).
- `blocks` = top-level markdown blocks (heading/paragraph/code/blockquote/list/table/math/hr/anchor/other). `html` is rendered HTML for the block. `id` = `v2-b-${index}`. Heading DOM id = `v2-h-${headingIndex}` (put on the h1..h6 in html; heading object id equals that). `text` = plain searchable text (anchor ids are not searchable).
- Code fence: html is `<pre class="v2-code" data-v2-lang="js"><code class="v2-code-raw">escaped code</code></pre>` (no highlight yet); set block.lang + block.text = raw code.
- Math placeholders: block math `<div class="v2-math-block" data-v2-tex="escaped"></div>`; inline math `<span class="v2-math-inline" data-v2-tex="escaped"></span>`. `text` includes raw TeX.
- Outline heading HTML: `headings[].html` flattens markdown emphasis / code / links to escaped prose (so outline buttons never nest links) and keeps math as the same inert `v2-math-inline` / `v2-math-display` placeholders as the article. It contains no KaTeX DOM at parse time; `OutlinePanel` typesets it through `hydrateMath()` when the panel opens.
- Other markdown-it output: html:false, linkify:true, typographer:false, breaks:false; GFM tables + strikethrough built in; add simple task-list checkboxes; external/non-hash links get `target="_blank" rel="noreferrer noopener"`; images `loading="lazy" decoding="async"`. Local-image rewriting uses `src/client/images.js` (`resolveImageDestination` / `fileMediaUrl`); URLs match the host preview's authenticated `/api/file` route on both HTTP(S) and `dsh-app://app/` bases.
- Anchor handling: an inline rule recognizes only an empty pure `<a id="…"></a>` / `<a name="…"></a>` (also both attributes, single quotes, uppercase, whitespace inside, or self-closing) with no other attributes. Standalone pure-anchor lines are isolated into their own paragraph even directly after a list; anchor-only paragraphs become `type: "anchor"` blocks with zero height, `text: ""` and HTML `<span class="v2-anchor" id="…" data-v2-anchor="1" aria-hidden="true"></span>` (multiple anchors concatenate). Anchors inside headings/paragraphs use the same span and are omitted from `text`/stats. Any other raw HTML (`href`, events, style, non-empty `<a>`, `<script>`, malformed/unsafe ids) stays escaped text; inline/fenced code stays literal. Hash-only links (`#…` and bare `#`) get `data-v2-anchor-link="<decoded id>"` (empty for bare `#`) and no `target="_blank"`; external/relative file links keep `target="_blank" rel="noreferrer noopener"`.
- Empty/whitespace doc: blocks=[], headings=[], stats zeros.

### hydrate.js
```js
export function hydrateBlock(el, block)   // el = block wrapper; idempotent; hydrates math (katex.render) + code highlight (highlight.js core) inside el
export function hydrateMath(root) -> number   // hydrates inert math placeholders inside a container (used by the outline portal); idempotent, guarded, returns count
export function normalizeCompatibilityTex(tex) -> string   // maps undefined chemistry shorthand \heat -> \Delta (command-boundary aware); shared by rendering and quoting
export function isBlockHydrated(el) -> boolean
```
- Use `katex` pinned to **0.18.7** — the version whose CSS the DSH host page loads (0.16 HTML against 0.18 host CSS renders scripts at 1em). Do not bundle KaTeX CSS fonts; host page supplies the matching stylesheet. Re-check the pin whenever the host upgrades. Inline math defaults to `overflow-x: visible`; add `.is-wide` only after batched rAF measurement when `scrollWidth - clientWidth > 6px`. Export `refreshMathFit(root)` and call it after pane/font/width changes. Use `highlight.js/lib/core` with registered common languages (js, ts, python, json, bash/shell, html/xml, css, markdown, cpp, c, java, go, rust, sql, yaml, diff); unknown lang -> plain. Add a copy button to hydrated code blocks (`<button class="v2-copy" ...>Copy</button>`) that copies raw code text via navigator.clipboard; click feedback via class `is-copied`.
- Normalize compatibility shorthands before the first `katex.render` attempt: `normalizeCompatibilityTex()` rewrites `\heat` (command-boundary aware, so `\heating` is untouched) to standard `\Delta`. Chemistry notes use `\xrightarrow{\heat}` inside `\mathrm{…}`; KaTeX has no `\heat` command and the whole formula would otherwise fall back to raw TeX. Keep the authored `data-v2-tex` and `aria-label` unchanged; quoted formulas use the normalized TeX so the host chat can render them too.
- Never throw into React render; catch and fall back to plain text.

### settings.js
```js
export const THEMES = [{ id, name, nameEn, bg, fg, ... }]   // at least paper, sepia, light, dark
export const DEFAULT_SETTINGS = { theme: "paper", fontSize: 17, lineHeight: 1.8, contentWidth: 760, font: "sans" }
export function loadSettings() -> settings (localStorage, safe)
export function saveSettings(settings)
export function buildCssVars(settings) -> { "--v2-bg": ..., ... } // object applied as inline style on .v2-reader
```
- Theme tokens should cover: bg, fg, muted, border, accent, code-bg, code-fg, panel-bg, hover, selection, quote-bg, shadow, link.

### ui.jsx exports
```js
export function FloatingDock({ onOutline, onSearch, onSettings, onTheme, onFontDown, onFontUp, fontSize, paneWidth, title, theme, t, panel, instanceId, chromeStyle })  // fixed top toolbar (keeps the historical name)
export function OutlinePanel({ headings, activeId, onSelect, onClose, t, theme, instanceId, chromeStyle })
export function SearchPanel({ query, onQuery, matches, index, onNext, onPrev, onSelect, onClose, t, theme, blocks, focusSignal, maxHits, instanceId, chromeStyle })
export function SettingsPanel({ settings, onChange, onReset, onClose, t, theme, instanceId, chromeStyle })
export function Toast({ message, onDone, theme, duration, instanceId, chromeStyle })
export function QuoteAction({ anchor, onQuote, t, theme, instanceId, chromeStyle })  // selection quote pill affixed near the reader selection
```
- All panels are portalled fixed elements (right side, below the top toolbar at +60px), with close on Escape/outside click. Focus trap not mandatory; aria labels yes. Every portalled root receives its own instance's `chromeStyle` (theme tokens + measured `--v2-pane-*` box) and `data-v2-instance`; nothing is scoped on shared `<html>`. The toolbar is fixed to `--v2-pane-top` and uses `is-compact`/`is-narrow` pane-width classes.
- `t` = tiny i18n function from Reader (zh when navigator.language starts zh, else en).

### Reader.jsx
- `export function Reader(props)`; read `text = props.content?.kind === "text" ? props.content.text : ""`, `streaming = !props.content?.eof`.
- Image plumbing: call the slot-provided `props.useResource(resourceAddress)` and read `.value.absolutePath`; build `imageContext = {baseUri: document.baseURI, documentPath}` and pass it to the initial `safeParse` and every reparse. The parse effect includes `imageBaseUri` / `documentPath` in its equality check and commits immediately when metadata arrives, even while the text is unchanged or still streaming. Browser `document.baseURI` supplies `http(s)` or `dsh-app://app/`; the reader never reads source files.
- Anchor navigation: estimate `anchor` blocks at 0 px (`contain-intrinsic-size: auto 0px`, no block padding). Delegate clicks on `a[data-v2-anchor-link]` inside `.v2-blocks` (plain left clicks without modifiers): `preventDefault`, find the matching `[id]` inside this reader by exact attribute comparison (never interpolate the id into a selector), then call `jumpToBlock()` with `JUMP_OFFSET` and smooth behavior; a section anchor flashes the following `.v2-block` when it is a zero-height anchor block. A bare `#` scrolls to top; unknown ids are a no-op; modifier clicks fall through.
- Root `.v2-reader` with `data-v2-reader`, its instance id and inline CSS vars from settings + measured pane box. Inside: `.v2-hero` (title from resourceAddress last segment or content? use resourceAddress), `.v2-stats`, `.v2-blocks` (map blocks to `<div class="v2-block" data-v2-block-index data-v2-type data-v2-block-id>` with dangerouslySetInnerHTML). `.v2-footer` end mark.
- Scroller discovery: `root.closest("[data-textpreview-body]")`; attach passive scroll -> rAF update progress fill transform (`scaleX`), no state.
- Hydration: IntersectionObserver(root=scroller, rootMargin: "600px 0px") observing `.v2-block`; on intersect -> hydrateBlock; unobserve when hydrated (re-observe on new parse).
- Active outline heading: IntersectionObserver(root=scroller, rootMargin: "-8% 0px -82% 0px") on heading blocks; set active heading id via state only when it changes.
- Search: matches = findMatches(blocks, query); current index; on next/prev scroll to block (getBoundingClientRect relative to scroller; add 24px margin) + add flash class to block for 1.2s; no text-range highlight required in v1.
- Outline jump: scroll to block element offset with `scroller.scrollTo({top, behavior: reduced ? "auto" : "smooth"})`.
- Settings persisted via settings.js; theme quick-toggle cycles themes; `Ctrl/Cmd+F` opens search and focuses input; Escape closes panel; `/` opens search only when not typing. With several mounted readers (split right sidebar / floating previews), keyboard shortcuts and Escape are handled only by the active or target-owning instance, and focus restoration targets that instance's own toolbar button.
- Selection quote: Reader receives the session-standard `inputActions`; when a non-empty selection has both endpoints inside this reader's `.v2-blocks`, show a fixed `QuoteAction` pill near the selection and, on click, re-read the live selection and call `inputActions.insertQuote(text)` (feature-detect). Never write composer DOM; success clears the selection and hides the pill, failure keeps both and shows a toast. Position and theme follow the same instance scope; hide on collapse, scroll, resize, Escape, outside click, empty doc and doc switch. Quote text keeps visible prose / line breaks / code indentation, but replaces each touched math placeholder with its `data-v2-tex` source (normalized through `normalizeCompatibilityTex`) as `$…$` inline or standalone `$$…$$` display TeX (multiline display uses `$$` on its own lines); a range edge inside a hydrated formula widens to the whole formula, and cross-block boundaries are normalized to the cloned block before `Range#toString`.
- Pane geometry/visibility: measure the reader's own `[data-textpreview-body]` box and treat `visibility:hidden`, `inert`/`aria-hidden` ancestors and off-screen rects as hidden (no chrome, no active shortcut ownership). Re-measure on ResizeObserver, window resize, IntersectionObserver and ancestor attribute mutations, with a bounded rAF follow window for position-only host transitions; yield keyboard shortcuts to open host overlays (`[aria-modal="true"]`, menus, shortcut modal, inert root).
- Streaming: debounce parse 160ms; when text is settled parse immediately. Keep previous blocks during reparse to avoid blank flicker. Cancel timers on unmount/doc change.
- Empty text: show empty state `.v2-empty` ("No content / 暂无内容").
- Optional: doc switch resets scrollTop to 0? The host likely resets; don't force unless simple.

## CSS class contract (css-dev)
Root + blocks: `.v2-reader`, `.v2-hero`, `.v2-title`, `.v2-stats`, `.v2-blocks`, `.v2-block`, `.v2-block[data-v2-type="heading|paragraph|code|blockquote|list|table|math|hr|anchor"]`, `.v2-footer`, `.v2-empty`.
Inline markdown: `.v2-reader h1..h6`, `p`, `a`, `blockquote`, `ul/ol`, `li`, `table`, `thead`, `th`, `td`, `img`, `hr`, `strong`, `em`, `del`, `code` (inline), `pre.v2-code > code`, `.v2-code-lang`, `.v2-copy`, `.v2-copy.is-copied`, `.v2-math-inline`, `.v2-math-block`, `.katex-display`, `.v2-image-fallback`, `.v2-anchor`.
Chrome (portalled): `.v2-progress`, `.v2-progress-fill`, `.v2-dock.v2-toolbar`, `.v2-toolbar-lead`, `.v2-toolbar-title`, `.v2-toolbar-actions`, `.v2-toolbar-label`, `.v2-toolbar-step`, `.v2-toolbar-fontvalue`, `.v2-dock-btn`, `.v2-dock-sep`, `.v2-dock-btn` (4 actions: outline/search/theme/settings), `.v2-panel`, `.v2-panel-head`, `.v2-panel-close`, `.v2-outline-item`, `.v2-outline-item.is-active`, `.v2-outline-level-1..6`, `.v2-search-input`, `.v2-search-count`, `.v2-search-actions`, `.v2-btn`, `.v2-settings-row`, `.v2-theme-grid`, `.v2-theme-card`, `.v2-theme-card.is-active`, `.v2-range`, `.v2-toast`, `.v2-flash`.
Design: calm editorial reading; warm paper default; serif heading + readable sans body; generous spacing; responsive width `min(100%, var(--v2-width))`; centered article; no sticky. Top toolbar: 46px fixed pane-anchored bar with title + icon/labels + A−/A+, pane-width responsive. Inline math: no scrollbar unless `.is-wide` (real overflow > 6px). Use `content-visibility:auto; contain-intrinsic-size:auto 60px` on `.v2-block` with type-specific estimates (`heading` 56px, `code` 240px, `math` 96px, `table` 220px, `list` 120px, `blockquote` 120px, `hr` 40px, `anchor` 0px); `.v2-anchor` itself is a zero-footprint inline target.
Must look good at 1440×900 and ~600px sidebar width; dark/sepia themes; reduced-motion support.

## Verification
- `node scripts/check.mjs` (docs-check): parser unit checks on fixtures (block count, heading count, math/code placeholders, stats, findMatches), no forbidden imports (`MarkdownText`, `dsh-client-ui-primitives`), built bundle syntax, manifest, CSS guard (no `position: sticky` inside reader; content-visibility present).
- Image checks: `resolveImageDestination` covers relative/parent/encoded/absolute/CJK paths, HTTP and `dsh-app://app/` bases, remote/data pass-through, and unresolved alt fallback; `parseDocument` checks context rewriting, context-aware cache separation, and pure-parser compatibility; static Reader wiring checks `useResource → absolutePath → imageContext`.
- Anchor checks: `parseDocument` covers standalone anchors, an anchor directly after a list (must not remain in the list), multiple anchors, anchors inside headings/paragraphs and uppercase/single-quoted/self-closing forms; unsafe/non-empty raw HTML and inline/fenced code remain escaped/literal; hash-only links versus external/file links; static Reader checks cover click delegation to `jumpToBlock`, 0 px estimate, bare `#` top jump and CSS contract/intrinsic-size rules.
- `bench-dev`: isolated DSH Web profile for v2 (not live 59723), Edge CDP; measure open time + native wheel (reuse patterns from D:\dsh_bas_work\team\wheel-out\scripts\bench-wheel.mjs; adapt selectors to data-v2-*), compare old B9B5 numbers; screenshots; verify 163 headings/194 KaTeX/40 code blocks, outline/search/theme/keyboard, streaming, doc switch, no page errors.
- Acceptance: no crash/page errors; rapid + burst wheel rAF p99 < 16 ms (stretch), layouts during 5s wheel <= 8, DOM nodes well below old; outline/search/theme work; visual quality good.

## Existing references
- Old plugin source (reference only, do not import): D:\dsh_bas_work\src\client\*.jsx.
- Old wheel benchmark harness: D:\dsh_bas_work\team\wheel-out\scripts\bench-wheel.mjs, cdp.mjs; results in team/wheel-out/live-*.
- Fixtures: D:\dsh_bas_work\.local\perf\fixtures\long-doc.md (436,764 B), long-annotated.md, small-doc.md.
- DSH docs skill content was loaded earlier; plugin registration contract = old `src/client/index.jsx`.
