/**
 * v2 functional verification in the real DSH Web UI (isolated env :59650 / CDP :9350).
 * Covers: open counts, lazy hydration -> full render, outline, search, keyboard,
 * themes/settings/persistence, copy, streaming + settle + empty state, doc switch, narrow layout.
 */
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { connect, dismissOverlays, ensureWorkspaceFiles, openDoc, closeDocTab, state, docMatches, sleep, metricsSnapshot, pickMetrics, deltaMetrics, BENCH_ROOT, FIXTURES, sha256, round, pageResetScroll } from './bench-lib.mjs'

const parser = await import('file:///D:/dsh_reading_v2/src/client/parser.js')
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const OUT = process.env.VERIFY_OUT_DIR ?? BENCH_ROOT + '/out/verify-' + STAMP
mkdirSync(OUT + '/screenshots', { recursive: true })
const { cdp, pageErrors } = await connect()
const navEvents = []
await cdp.send('Inspector.enable').catch(() => {})
cdp.on('Page.frameStartedLoading', () => navEvents.push({ type: 'frameStartedLoading', t: Date.now() }))
cdp.on('Page.frameNavigated', p => navEvents.push({ type: 'frameNavigated', url: p.frame?.url || '', t: Date.now() }))
cdp.on('Inspector.targetCrashed', () => navEvents.push({ type: 'targetCrashed', t: Date.now() }))
cdp.on('Runtime.executionContextsCleared', () => navEvents.push({ type: 'executionContextsCleared', t: Date.now() }))
await sleep(1600)

const checks = []
function check (name, ok, detail) { checks.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 420) : '')) }
async function section (name, fn) { console.log('\n## ' + name); try { await fn() } catch (e) { console.log('SECTION ERROR ' + name + ': ' + (e.stack || e)); checks.push({ name: name + ' [section]', ok: false, detail: String(e.message || e) }) } }
const ev = code => cdp.evaluate(code)
const st = () => state(cdp)
const sleepMs = ms => sleep(ms)
async function shot (name) { try { writeFileSync(OUT + '/screenshots/' + name, await cdp.screenshot()); console.log('  shot ' + name) } catch (e) { console.log('  shot FAILED ' + name + ': ' + (e.message || e)) } }
async function waitFor (pred, timeoutMs = 8000, stepMs = 120) { const t0 = Date.now(); let s; while (Date.now() - t0 < timeoutMs) { s = await st(); if (pred(s)) return { ok: true, state: s, waitedMs: Date.now() - t0 }; await sleepMs(stepMs) } s = await st(); return { ok: false, state: s, waitedMs: Date.now() - t0 } }
async function clickDock (action) { const sel = JSON.stringify('.v2-dock-btn[data-v2-action="' + action + '"]'); return ev('(() => { const b = document.querySelector(' + sel + '); if (b) { b.click(); return true } return false })()') }
async function keyEvent (key, modifiers = 0, vk = 0, code = key) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
}
async function typeText (text, gapMs = 35) { for (const ch of text) { await cdp.send('Input.insertText', { text: ch }); await sleepMs(gapMs) } }
async function setRange (name, value) {
  const sel = JSON.stringify('.v2-range[data-v2-setting="' + name + '"]')
  const val = JSON.stringify(String(value))
  return ev('(() => { const el = document.querySelector(' + sel + '); if (!el) return false; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; setter.call(el, ' + val + '); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true })()')
}
function sumLt (arr) { return { count: arr.length, totalMs: round(arr.reduce((a, e) => a + e.dur, 0)), maxMs: round(arr.reduce((a, e) => Math.max(a, e.dur), 0)) } }

const longText = readFileSync(FIXTURES + '/long-doc.md', 'utf8')
const seedText = readFileSync(FIXTURES + '/stream-seed.md', 'utf8')
const smallText = readFileSync(FIXTURES + '/small-doc.md', 'utf8')
const gtLong = parser.parseDocument(longText)
const gtSeed = parser.parseDocument(seedText)
const gtSmall = parser.parseDocument(smallText)
const gtMatches = parser.findMatches(gtLong.blocks, 'consensus')
const countMath = doc => doc.blocks.reduce((n, b) => n + ((String(b.html || '').match(/class="v2-math-/g) || []).length), 0)
const gtSmallMath = countMath(gtSmall); const gtLongMath = countMath(gtLong)
const results = { startedAt: new Date().toISOString(), env: { dshPort: 59650, cdpPort: 9350 }, plugin: { libBytes: readFileSync('D:/dsh_reading_v2/lib/client.js').length, sha256: sha256(readFileSync('D:/dsh_reading_v2/lib/client.js')) }, groundTruth: { long: { blocks: gtLong.blocks.length, headings: gtLong.headings.length, h1: gtLong.headings.filter(h => h.level === 1).length, h2: gtLong.headings.filter(h => h.level === 2).length, h3: gtLong.headings.filter(h => h.level === 3).length, h4: gtLong.headings.filter(h => h.level === 4).length, stats: gtLong.stats, consensusMatches: gtMatches.length, firstMatchBlock: gtMatches[0]?.blockIndex }, small: { blocks: gtSmall.blocks.length, headings: gtSmall.headings.length, code: gtSmall.blocks.filter(b => b.type === 'code').length, mathPlaceholders: gtSmallMath }, seed: { blocks: gtSeed.blocks.length, headings: gtSeed.headings.length } } }
console.log('GROUND TRUTH ' + JSON.stringify(results.groundTruth))
let lastObserved = {}

try {
  await cdp.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: 'http://127.0.0.1:59650' }).catch(() => {})
  await ev('localStorage.removeItem("dsh.bmr.v2.settings"); true')
  await dismissOverlays(cdp)
  check('workspace files pane available', await ensureWorkspaceFiles(cdp), null)

  /* ───────────── 1. open + counts ───────────── */
  await section('1. Open long-doc: counts, stats, chrome, lazy hydration', async () => {
    const t0 = Date.now()
    const opened = await openDoc(cdp, 'long-doc.md', { expectHeadings: 163, timeoutMs: 30000 })
    await sleepMs(450)
    const s = await st()
    lastObserved.open = s
    check('reader root visible + preview id better-markdown-reading-v2', s.reader && s.visible && s.preview === 'better-markdown-reading-v2', { reader: s.reader, visible: s.visible, preview: s.preview, title: s.title })
    check('title resolves long-doc', /long-doc/i.test(String(s.title || '')), { title: s.title })
    check('blocks = ' + gtLong.blocks.length, s.blocks === gtLong.blocks.length, { blocks: s.blocks, expected: gtLong.blocks.length })
    check('163 headings (1 h1 / 11 h2 / 121 h3 / 30 h4)', s.headings === 163 && s.h1 === 1 && s.h2 === 11 && s.h3 === 121 && s.h4 === 30, { headings: s.headings, h1: s.h1, h2: s.h2, h3: s.h3, h4: s.h4 })
    check('40 code blocks present in DOM', s.codeBlocks === 40, { codeBlocks: s.codeBlocks })
    check('194 math placeholders present', s.mathPlaceholders === 194, { mathPlaceholders: s.mathPlaceholders })
    check('stats rendered (units/minutes/headings)', /58,?153/.test(String(s.stats)) && /163/.test(String(s.stats)), { stats: s.stats })
    check('chrome: progress bar + dock(4) + footer', s.progress.exists && s.progress.fill && s.dock.join(',') === 'outline,search,theme,settings' && s.footer, { progress: s.progress, dock: s.dock, footer: s.footer })
    check('lazy hydration: not all KaTeX/code hydrated at top', s.katex < 194 || s.codeHighlighted < 40, { katex: s.katex, codeHighlighted: s.codeHighlighted, hydratedBlocks: s.hydratedBlocks, hydratedAttr: s.hydratedAttr })
    check('reader DOM nodes small (< 12k, old ~40k)', s.readerNodes < 12000, { readerNodes: s.readerNodes, documentNodes: s.domNodes, blocks: s.blocks })
    check('no page/console errors on open', pageErrors.length === 0, pageErrors.slice(0, 5))
    results.open = { wallMs: Date.now() - t0, state: s }
    await shot('01-long-doc-top.png')
  })

  /* ───────────── 2. full hydration ───────────── */
  await section('2. Full render: 163 headings / 194 KaTeX / 40 highlighted code / copy', async () => {
    const initial = await st()
    const targetKatex = initial.mathPlaceholders; const targetCode = initial.codeBlocks
    const t0 = Date.now()
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = 0; await new Promise(r => setTimeout(r, 220)); return true })()')
    const pass1 = await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); const sleep = ms => new Promise(r => setTimeout(r, ms)); let steps = 0; let max = 0; for (let i = 0; i < 900; i++) { max = sc.scrollHeight - sc.clientHeight; const next = Math.min(max, sc.scrollTop + Math.max(260, Math.round(sc.clientHeight * 0.5))); sc.scrollTop = next; steps++; await sleep(75); if (next >= max - 1) break } return { steps, top: Math.round(sc.scrollTop), max: Math.round(max), scrollHeight: sc.scrollHeight } })()')
    let s = await st(); let lastK = -1; let lastC = -1; let lastHyd = -1; let lastChange = Date.now(); const waitStart = Date.now(); let drainSeen = null
    while (Date.now() - waitStart < 50000) {
      await sleepMs(450); s = await st()
      const tel = s.telemetry?.hydration || {}; const hyd = Number(tel.hydrated ?? -1); const queued = Number(tel.queued ?? -1)
      if (s.katex !== lastK || s.codeHighlighted !== lastC || hyd !== lastHyd) { lastK = s.katex; lastC = s.codeHighlighted; lastHyd = hyd; lastChange = Date.now() }
      const drained = queued >= 0 && hyd >= queued && queued > 0
      if ((drained || (s.katex >= targetKatex && s.codeHighlighted >= targetCode)) && Date.now() - lastChange > 1400) { drainSeen = { hydrated: hyd, queued, drained, waitedMs: Date.now() - waitStart }; break }
    }
    let remaining = await ev('(() => { const r = document.querySelector("[data-v2-reader]"); return [...r.querySelectorAll(".v2-block")].filter(b => (b.querySelector(".v2-math-inline,.v2-math-block") && !b.querySelector(".katex")) || (b.querySelector("pre.v2-code") && !b.querySelector("pre.v2-code[data-v2-code-hydrated]"))).map(b => Number(b.getAttribute("data-v2-block-index"))) })()')
    const remainingInitial = remaining.length
    for (const idx of remaining.slice(0, 40)) {
      await ev('(() => { const b = document.querySelectorAll(".v2-block")[' + idx + ']; if (!b) return false; const sc = document.querySelector("[data-textpreview-body]"); const sr = sc.getBoundingClientRect(); const br = b.getBoundingClientRect(); sc.scrollTop += (br.top - sr.top) - 260; return true })()')
      let isHyd = false
      for (let k = 0; k < 14 && !isHyd; k++) { await sleepMs(160); isHyd = await ev('(() => { const b = document.querySelectorAll(".v2-block")[' + idx + ']; return !!(b && ((b.querySelector(".v2-math-inline,.v2-math-block") && b.querySelector(".katex")) || (b.querySelector("pre.v2-code") && b.querySelector("pre.v2-code[data-v2-code-hydrated]")))) })()').catch(() => false) }
    }
    await sleepMs(1800)
    s = await st()
    lastObserved.hydrated = s
    results.hydration = { targetKatex, targetCode, initialKatex: initial.katex, initialCodeHighlighted: initial.codeHighlighted, pass1, remainingAtDrain: remainingInitial, drainSeen, elapsedMs: Date.now() - t0, final: { katex: s.katex, katexDisplay: s.katexDisplay, katexErrors: s.katexErrors, mathPlaceholders: s.mathPlaceholders, mathPlain: s.mathPlain, codeBlocks: s.codeBlocks, codeHighlighted: s.codeHighlighted, copyButtons: s.copyButtons, hydratedBlocks: s.hydratedBlocks, hydratedAttr: s.hydratedAttr, readerNodes: s.readerNodes, domNodes: s.domNodes, telemetry: s.telemetry } }
    check('all 194 math placeholders hydrated to KaTeX (0 errors, 0 plain left)', s.katex === targetKatex && s.katexErrors === 0 && s.mathPlain === 0, { katex: s.katex, target: targetKatex, katexErrors: s.katexErrors, mathPlain: s.mathPlain })
    check('all 40 code blocks highlighted + 40 copy buttons', s.codeHighlighted === targetCode && s.copyButtons === targetCode, { codeHighlighted: s.codeHighlighted, copyButtons: s.copyButtons, target: targetCode })
    check('163 headings still present after hydration', s.headings === 163, { headings: s.headings })
    check('hydration telemetry present (queued/hydrated/slices/maxSlice)', !!s.telemetry?.hydration && s.telemetry.hydration.hydrated >= 0, s.telemetry?.hydration || null)
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = Math.round((sc.scrollHeight - sc.clientHeight) * 0.46); await new Promise(r => setTimeout(r, 650)); return true })()')
    await shot('02-long-doc-hydrated-mid.png')
    // clipboard copy on first code block
    await ev('(() => { const pre = document.querySelector("pre.v2-code"); const b = pre && pre.closest(".v2-block"); if (!b) return false; const sc = document.querySelector("[data-textpreview-body]"); const sr = sc.getBoundingClientRect(); const br = b.getBoundingClientRect(); sc.scrollTop += (br.top - sr.top) - 180; return true })()')
    await sleepMs(700)
    const rawLen = await ev('(() => { const pre = document.querySelector("pre.v2-code[data-v2-code-hydrated]"); const c = pre && pre.querySelector("code"); const btn = pre && pre.querySelector(".v2-copy"); return c && btn ? { rawLen: (c.getAttribute("data-raw") || c.textContent || "").length, hasBtn: true, lang: pre.getAttribute("data-v2-lang"), label: pre.querySelector(".v2-code-lang")?.innerText?.trim() || null } : { rawLen: -1, hasBtn: false } })()')
    const clickedCopy = await ev('(() => { const btn = document.querySelector("pre.v2-code[data-v2-code-hydrated] .v2-copy"); if (!btn) return false; btn.click(); return true })()')
    await sleepMs(220)
    const copied = await ev('(() => ({ copiedCount: document.querySelectorAll(".v2-copy.is-copied").length, cls: document.querySelector("pre.v2-code[data-v2-code-hydrated] .v2-copy")?.className || "" }))()')
    let clip = ''
    try { clip = await ev('navigator.clipboard.readText().catch(() => "")') } catch (e) { clip = '' }
    results.copy = { rawLen, clickedCopy, copied, clipLen: (clip || '').length, clipStart: String(clip || '').slice(0, 80) }
    check('copy button works (is-copied + clipboard non-empty)', clickedCopy && copied.copiedCount >= 1 && String(clip || '').length > 20, { raw: rawLen, copied, clipLen: (clip || '').length, clipStart: String(clip || '').slice(0, 60) })
    await sleepMs(900)
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = 0; await new Promise(r => setTimeout(r, 450)); return true })()')
  })

  /* ───────────── 3. outline ───────────── */
  await section('3. Outline panel: 163 items, active heading, jump, flash, Escape/close', async () => {
    await clickDock('outline'); await sleepMs(400)
    let s = await st()
    check('outline panel opens with 163 items', s.panels.includes('outline') && s.outlineItems === 163, { panels: s.panels, outlineItems: s.outlineItems })
    check('outline marks an active heading at top', s.outlineActive.length === 1, { active: s.outlineActive })
    const activeTop = s.outlineActive[0]?.text || null
    await shot('03-outline-panel.png')
    const target = await ev('(() => { const items = [...document.querySelectorAll(".v2-outline-item")]; const it = items[12]; if (!it) return null; const id = it.getAttribute("data-v2-heading-id"); const text = (it.innerText || "").replace(/\s+/g, " ").trim(); it.click(); return { id, text, index: 12 } })()')
    await sleepMs(180)
    const mid = await st()
    const flashAfterClick = await ev('(() => { const f = document.querySelector(".v2-block.v2-flash"); return f ? Number(f.getAttribute("data-v2-block-index")) : null })()')
    check('clicking outline item closes panel + flashes target block', target && mid.panels.length === 0 && flashAfterClick !== null, { target, panels: mid.panels, flashAfterClick })
    await sleepMs(1500)
    s = await st()
    const jump = await ev('(() => { const r = document.querySelector("[data-v2-reader]"); const h = r.querySelector("#" + CSS.escape(' + JSON.stringify(target?.id || '') + ')); const sc = document.querySelector("[data-textpreview-body]"); if (!h || !sc) return null; const b = h.closest(".v2-block"); const sr = sc.getBoundingClientRect(); const br = b.getBoundingClientRect(); return { deltaTop: Math.round(br.top - sr.top), scrollTop: Math.round(sc.scrollTop), blockIndex: Number(b.getAttribute("data-v2-block-index")) } })()')
    check('outline jump scrolls document to target heading', s.scroller.top > 500 && jump && jump.scrollTop > 500, { target, jump, scrollTop: s.scroller.top })
    await clickDock('outline'); await sleepMs(400)
    s = await st()
    check('reopened outline active item follows jump target', s.outlineActive.length === 1 && s.outlineActive[0].id === target?.id, { active: s.outlineActive, target })
    results.outline = { activeTop, target, flashAfterClick, jump, activeAfter: s.outlineActive }
    await shot('04-outline-jump.png')
    await keyEvent('Escape', 0, 27, 'Escape'); await sleepMs(300)
    s = await st()
    check('Escape closes outline panel', s.panels.length === 0, { panels: s.panels })
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = 0; await new Promise(r => setTimeout(r, 500)); return true })()')
  })

  /* ───────────── 4. search ───────────── */
  await section('4. Search: Ctrl+F, typing, counts, Enter, hit click, no-match, / shortcut, Escape', async () => {
    await ev('window.focus(); document.body.focus(); true').catch(() => {})
    await keyEvent('f', 2, 70, 'KeyF'); await sleepMs(450)
    let s = await st()
    check('Ctrl+F opens search panel and focuses input', s.panels.includes('search') && /search-input/.test(String(s.activeEl)), { panels: s.panels, activeEl: s.activeEl })
    await typeText('consensus', 38); await sleepMs(800)
    s = await st()
    const expectedTotal = gtMatches.length
    results.search = { expectedTotal, firstMatchBlock: gtMatches[0]?.blockIndex, afterType: { input: s.searchInput, count: s.searchCount, hits: s.searchHits, scrollTop: s.scroller.top, flash: await ev('(() => { const f = document.querySelector(".v2-block.v2-flash"); return f ? Number(f.getAttribute("data-v2-block-index")) : null })()') } }
    check('typed query "consensus" captured', s.searchInput === 'consensus', { input: s.searchInput, activeEl: s.activeEl })
    check('search count = 1 / ' + expectedTotal + ' (ground truth ' + expectedTotal + ' occurrences)', String(s.searchCount).replace(/\s/g, ' ').startsWith('1 / ' + expectedTotal), { count: s.searchCount, hits: s.searchHits, expectedTotal })
    check('search result list rendered (capped list, 60 hits)', s.searchHits > 0 && s.searchHits <= 60, { hits: s.searchHits })
    check('typing jumps to first match (scroll + flash)', s.scroller.top > 0 || results.search.afterType.flash === gtMatches[0]?.blockIndex, { scrollTop: s.scroller.top, flash: results.search.afterType.flash, firstMatchBlock: gtMatches[0]?.blockIndex })
    await shot('05-search-results.png')
    await keyEvent('Enter', 0, 13, 'Enter'); await sleepMs(750)
    s = await st()
    const afterEnter = { count: s.searchCount, activeHit: await ev('(() => { const h = document.querySelector(".v2-search-hit.is-active"); return h ? Number(h.getAttribute("data-v2-search-hit-index")) : null })()'), scrollTop: s.scroller.top, flash: await ev('(() => { const f = document.querySelector(".v2-block.v2-flash"); return f ? Number(f.getAttribute("data-v2-block-index")) : null })()') }
    results.search.afterEnter = afterEnter
    check('Enter advances to match 2 / ' + expectedTotal + ' and jumps/flashes', String(s.searchCount).replace(/\s/g, ' ').startsWith('2 / ') && afterEnter.activeHit === 1 && afterEnter.flash === gtMatches[1]?.blockIndex, { afterEnter, secondBlock: gtMatches[1]?.blockIndex })
    // click 3rd hit
    const hitClicked = await ev('(() => { const h = document.querySelectorAll(".v2-search-hit")[2]; if (!h) return null; const idx = Number(h.getAttribute("data-v2-search-hit-index")); const block = Number(h.getAttribute("data-v2-search-block")); h.click(); return { idx, block } })()')
    await sleepMs(800)
    s = await st()
    const afterHit = { count: s.searchCount, activeHit: await ev('(() => { const h = document.querySelector(".v2-search-hit.is-active"); return h ? Number(h.getAttribute("data-v2-search-hit-index")) : null })()'), scrollTop: s.scroller.top, flash: await ev('(() => { const f = document.querySelector(".v2-block.v2-flash"); return f ? Number(f.getAttribute("data-v2-block-index")) : null })()'), panels: s.panels }
    results.search.afterHit = { hitClicked, afterHit }
    check('clicking 3rd search hit selects it + scrolls/flashes its block', hitClicked && afterHit.activeHit === 2 && afterHit.flash === hitClicked.block, { hitClicked, afterHit, expectedBlock: gtMatches[2]?.blockIndex })
    await keyEvent('Escape', 0, 27, 'Escape'); await sleepMs(300)
    s = await st()
    check('Escape closes search panel', s.panels.length === 0, { panels: s.panels })
    // '/' shortcut from document body (non-typing)
    await ev('(() => { const a = document.activeElement; if (a && a.blur) a.blur(); return true })()')
    await keyEvent('/', 0, 191, 'Slash'); await sleepMs(450)
    s = await st()
    check('"/" opens search and focuses input', s.panels.includes('search') && /search-input/.test(String(s.activeEl)), { panels: s.panels, activeEl: s.activeEl })
    await typeText('zzzznotfound', 25); await sleepMs(650)
    s = await st()
    check('no-match query shows 0 / 0 and no hits', s.searchInput === 'zzzznotfound' && s.searchCount === '0 / 0' && s.searchHits === 0, { input: s.searchInput, count: s.searchCount, hits: s.searchHits })
    await keyEvent('Escape', 0, 27, 'Escape'); await sleepMs(300)
    s = await st()
    check('Escape closes no-match search', s.panels.length === 0, { panels: s.panels })
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = 0; await new Promise(r => setTimeout(r, 350)); return true })()')
  })

  /* ───────────── 5. theme + settings + persistence ───────────── */
  await section('5. Theme cycle, settings panel, font/width controls, reset, persistence', async () => {
    await sleepMs(450)
    let s0 = await st()
    const seq = []
    for (let i = 0; i < 4; i++) { await clickDock('theme'); await sleepMs(360); const s = await st(); seq.push({ theme: s.theme, bg: s.rootVars?.bg, htmlBg: s.htmlVars?.bg, toast: s.toast, scrollTop: s.scroller.top }) }
    results.themeCycle = { start: { theme: s0.theme, bg: s0.rootVars?.bg }, seq }
    check('theme button cycles 4 themes (paper→sepia→light→dark→paper) with distinct bg', seq.length === 4 && seq[3].theme === s0.theme && new Set(seq.map(x => x.bg)).size === 4, { order: seq.map(x => x.theme + ':' + x.bg), toasts: seq.map(x => x.toast) })
    check('theme change does not scroll reader', seq.every(x => x.scrollTop === s0.scroller.top), { startTop: s0.scroller.top, seqTops: seq.map(x => x.scrollTop) })
    await clickDock('settings'); await sleepMs(450)
    let s = await st()
    check('settings panel opens with 4 theme cards, 3 range sliders, 2 font options', s.panels.includes('settings') && await ev('(() => ({ cards: document.querySelectorAll(".v2-theme-card[data-v2-theme-option]").length, sliders: document.querySelectorAll(".v2-range[data-v2-setting]").length, fonts: document.querySelectorAll(".v2-seg-btn[data-v2-font-option]").length, opts: [...document.querySelectorAll(".v2-theme-card")].map(e => e.getAttribute("data-v2-theme-option")) }))()').then(x => x.cards === 4 && x.sliders === 3 && x.fonts === 2), await ev('(() => ({ cards: document.querySelectorAll(".v2-theme-card[data-v2-theme-option]").length, sliders: document.querySelectorAll(".v2-range[data-v2-setting]").length, fonts: document.querySelectorAll(".v2-seg-btn[data-v2-font-option]").length }))()'))
    await shot('06-settings-panel.png')
    const seg = await ev('document.querySelector(".v2-theme-card[data-v2-theme-option=\\"dark\\"]")?.click(); true')
    await sleepMs(450)
    s = await st()
    check('dark theme card applies dark theme + bg + active card', s.theme === 'dark' && s.rootVars?.bg && /#|rgb/.test(s.rootVars.bg) && await ev('!!document.querySelector(".v2-theme-card[data-v2-theme-option=\\"dark\\"].is-active")'), { theme: s.theme, bg: s.rootVars?.bg, htmlBg: s.htmlVars?.bg })
    // close settings for clean dark screenshot
    await keyEvent('Escape', 0, 27, 'Escape'); await sleepMs(350); await shot('07-theme-dark.png')
    await clickDock('settings'); await sleepMs(400)
    await ev('document.querySelector(".v2-theme-card[data-v2-theme-option=\\"sepia\\"]")?.click(); true'); await sleepMs(450)
    s = await st()
    check('sepia theme card applies sepia', s.theme === 'sepia', { theme: s.theme, bg: s.rootVars?.bg })
    await keyEvent('Escape', 0, 27, 'Escape'); await sleepMs(300); await shot('08-theme-sepia.png')
    // settings: fontSize, contentWidth, font
    await clickDock('settings'); await sleepMs(400)
    await setRange('fontSize', 20); await setRange('contentWidth', 820); await setRange('lineHeight', 2.0); await sleepMs(400)
    s = await st()
    const vals = await ev('(() => ({ fs: document.querySelector("[data-v2-value=\\"fontSize\\"]")?.innerText, lh: document.querySelector("[data-v2-value=\\"lineHeight\\"]")?.innerText, w: document.querySelector("[data-v2-value=\\"contentWidth\\"]")?.innerText, ranges: [...document.querySelectorAll(".v2-range")].map(e => e.value) }))()')
    results.settings = { afterRanges: { fontSize: s.rootVars?.fontSize, width: s.rootVars?.width, lineHeight: s.rootVars?.lineHeight, vals } }
    check('font size / line height / width sliders update root vars + labels', s.rootVars?.fontSize === '20px' && s.rootVars?.width === '820px' && s.rootVars?.lineHeight === '2' && vals.fs === '20px' && vals.w === '820px', results.settings.afterRanges)
    await ev('document.querySelector(".v2-seg-btn[data-v2-font-option=\\"serif\\"]")?.click(); true'); await sleepMs(350)
    s = await st()
    check('body font switch to serif applies data-v2-font', s.font === 'serif', { font: s.font })
    // reset defaults
    await ev('document.querySelector("[data-v2-action=\\"reset-settings\\"]")?.click(); true'); await sleepMs(450)
    s = await st()
    check('reset restores defaults (paper, 17px, sans, 760px) + toast', s.theme === 'paper' && s.rootVars?.fontSize === '17px' && s.rootVars?.width === '760px' && s.font === 'sans' && !!s.toast, { theme: s.theme, vars: s.rootVars, font: s.font, toast: s.toast })
    results.settings.afterReset = { theme: s.theme, vars: s.rootVars, font: s.font, toast: s.toast }
    // persistence: set sepia + font 21 then reload
    await ev('document.querySelector(".v2-theme-card[data-v2-theme-option=\\"sepia\\"]")?.click(); true'); await sleepMs(250)
    await setRange('fontSize', 21); await sleepMs(400)
    const ls = await ev('localStorage.getItem("dsh.bmr.v2.settings")')
    await keyEvent('Escape', 0, 27, 'Escape'); await sleepMs(250)
    const beforeReload = await st()
    const load = cdp.once('Page.loadEventFired', 30000).catch(() => null)
    await cdp.send('Page.reload', { ignoreCache: false }); await load; await sleepMs(3000)
    await dismissOverlays(cdp)
    const reloaded = await openDoc(cdp, 'long-doc.md', { expectHeadings: 163, timeoutMs: 30000 }).catch(e => ({ error: String(e.message || e) }))
    await sleepMs(500)
    s = await st()
    results.persistence = { stored: ls, beforeReload: { theme: beforeReload.theme, fontSize: beforeReload.rootVars?.fontSize, font: beforeReload.font }, afterReload: { theme: s.theme, fontSize: s.rootVars?.fontSize, font: s.font, blocks: s.blocks } }
    check('settings persist across page reload (sepia + 21px restored)', s.theme === 'sepia' && s.rootVars?.fontSize === '21px' && s.blocks === gtLong.blocks.length, results.persistence.afterReload)
    // restore defaults and close
    await sleepMs(400)
    await clickDock('settings'); await sleepMs(400)
    await ev('document.querySelector("[data-v2-action=\\"reset-settings\\"]")?.click(); true'); await sleepMs(500)
    await keyEvent('Escape', 0, 27, 'Escape'); await sleepMs(350)
    s = await st()
    check('settings restored to defaults after persistence test', s.theme === 'paper' && s.rootVars?.fontSize === '17px' && s.font === 'sans', { theme: s.theme, vars: s.rootVars })
    // outside click closes panel
    await clickDock('outline'); await sleepMs(450)
    await ev('document.querySelector(".v2-hero")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); true'); await sleepMs(300)
    s = await st()
    check('outside pointerdown closes a portalled panel', s.panels.length === 0, { panels: s.panels })
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = 0; await new Promise(r => setTimeout(r, 300)); return true })()')
  })

  /* ───────────── 6. streaming + settle + empty ───────────── */
  await section('6. Streaming: host watcher → debounced reparse, coalescing, no blank, settle, empty state', async () => {
    copyFileSync(FIXTURES + '/stream-seed.md', FIXTURES + '/stream-doc.md'); await sleepMs(350)
    await dismissOverlays(cdp)
    let s = await openDoc(cdp, 'stream-doc.md', { expectHeadings: 5, timeoutMs: 20000 }).catch(async e => { await ensureWorkspaceFiles(cdp, ['stream-doc.md']); return openDoc(cdp, 'stream-doc.md', { expectHeadings: 5, timeoutMs: 20000 }) })
    s = await st(); await sleepMs(600); s = await st()
    results.streaming = { seed: { blocks: s.blocks, headings: s.headings, streaming: s.streaming }, expectedSeed: { blocks: gtSeed.blocks.length, headings: gtSeed.headings.length } }
    check('stream-doc opens with seed content (blocks/headings match parser)', s.blocks === gtSeed.blocks.length && s.headings === 5 && docMatches(s, 'stream-doc.md'), { blocks: s.blocks, expected: gtSeed.blocks.length, headings: s.headings, title: s.title })
    await ev('(() => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = 0; const r = document.querySelector("[data-v2-reader]"); const W = window.__stream = { events: [], minBlocks: 1e9, maxBlocks: 0, active: true, lastN: -1, lastH: -1, start: performance.now() }; const sample = () => { if (!W.active) return; const n = r.querySelectorAll(".v2-block").length; const h = r.querySelectorAll(".v2-blocks h1,.v2-blocks h2,.v2-blocks h3,.v2-blocks h4,.v2-blocks h5,.v2-blocks h6").length; if (n < W.minBlocks) W.minBlocks = n; if (n > W.maxBlocks) W.maxBlocks = n; if (n !== W.lastN || h !== W.lastH) { W.lastN = n; W.lastH = h; W.events.push({ t: Math.round(performance.now() - W.start), n, h }) } requestAnimationFrame(sample) }; requestAnimationFrame(sample); return true })()')
    const chunks = 30
    const appendTimes = []
    const wall0 = Date.now()
    for (let i = 1; i <= chunks; i++) {
      const chunk = '\n\n## Streamed section ' + i + '\n\nStreaming chunk ' + i + ' about consensus, storage engines and durable logs; debounced reparse should coalesce these appended blocks without blanking the document.\n'
      const { appendFileSync } = await import('node:fs')
      appendFileSync(FIXTURES + '/stream-doc.md', chunk)
      appendTimes.push(Date.now() - wall0)
      await sleepMs(55)
    }
    const lastAppendAt = Date.now()
    const finalText = readFileSync(FIXTURES + '/stream-doc.md', 'utf8')
    const gtFinal = parser.parseDocument(finalText)
    let finalS = null
    const deadline = Date.now() + 18000
    while (Date.now() < deadline) { await sleepMs(100); const x = await st(); if (x.headings >= 5 + chunks && x.blocks === gtFinal.blocks.length && x.contentLen > 0) { finalS = x; break } }
    const settleLatencyMs = Date.now() - lastAppendAt
    await sleepMs(900)
    const streamInfo = await ev('(() => { const W = window.__stream; W.active = false; const r = document.querySelector("[data-v2-reader]"); const txt = r ? (r.textContent || "") : ""; return { minBlocks: W.minBlocks, maxBlocks: W.maxBlocks, events: W.events, updates: W.events.length, lastText: txt.includes("Streamed section 30"), hasFooter: !!r?.querySelector(".v2-footer"), streamingAttr: r?.getAttribute("data-v2-streaming"), stats: r?.querySelector(".v2-stats")?.innerText?.replace(/\\s+/g, " ").trim() || null } })()')
    s = await st()
    results.streaming.final = { expectedBlocks: gtFinal.blocks.length, expectedHeadings: gtFinal.headings.length, state: { blocks: s.blocks, headings: s.headings, contentLen: s.contentLen, streaming: s.streaming, stats: s.stats }, settleLatencyMs, appendSpanMs: lastAppendAt - wall0, updates: streamInfo.updates, minBlocks: streamInfo.minBlocks, maxBlocks: streamInfo.maxBlocks, lastText: streamInfo.lastText, hasFooter: streamInfo.hasFooter, streamingAttr: streamInfo.streamingAttr, telemetry: s.telemetry?.hydration || null }
    check('after 30 appended chunks: blocks + headings match parser ground truth', s.blocks === gtFinal.blocks.length && s.headings === 5 + chunks, { blocks: s.blocks, expectedBlocks: gtFinal.blocks.length, headings: s.headings, expectedHeadings: 5 + chunks })
    check('streaming coalesced: DOM updates <= appended chunks and >= 1', streamInfo.updates >= 1 && streamInfo.updates <= chunks, { updates: streamInfo.updates, chunks })
    check('never blank during streaming (min block count >= seed blocks)', streamInfo.minBlocks >= gtSeed.blocks.length, { minBlocks: streamInfo.minBlocks, seedBlocks: gtSeed.blocks.length })
    check('final chunk visible + settled within 6s of last append', streamInfo.lastText && settleLatencyMs < 6000, { settleLatencyMs, lastText: streamInfo.lastText })
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = sc.scrollHeight - sc.clientHeight; await new Promise(r => setTimeout(r, 500)); return true })()')
    await shot('09-streaming-settled.png')
    // empty state: truncate stream-doc
    const { writeFileSync: wf } = await import('node:fs')
    wf(FIXTURES + '/stream-doc.md', '   \n', 'utf8')
    const emptyWait = await waitFor(x => x.empty && x.reader, 9000, 150)
    check('empty document shows .v2-empty empty state (root data-v2-empty)', emptyWait.ok && emptyWait.state.emptyEl, { waitedMs: emptyWait.waitedMs, empty: emptyWait.state.empty, emptyEl: emptyWait.state.emptyEl, blocks: emptyWait.state.blocks, hero: emptyWait.state.heroText })
    results.streaming.empty = { waitedMs: emptyWait.waitedMs, state: { empty: emptyWait.state.empty, emptyEl: emptyWait.state.emptyEl, blocks: emptyWait.state.blocks } }
    await shot('10-empty-state.png')
    // recover
    copyFileSync(FIXTURES + '/stream-seed.md', FIXTURES + '/stream-doc.md'); await sleepMs(150)
    const rec = await waitFor(x => x.blocks === gtSeed.blocks.length && x.headings === 5 && !x.empty, 12000, 150)
    check('document recovers after stream truncation → seed restored', rec.ok, { waitedMs: rec.waitedMs, blocks: rec.state.blocks, headings: rec.state.headings, empty: rec.state.empty })
  })

  /* ───────────── 7. doc switch ───────────── */
  await section('7. Doc switch: stream-doc → small-doc → long-doc', async () => {
    await ensureWorkspaceFiles(cdp, ['small-doc.md', 'long-doc.md'])
    const t0 = Date.now()
    let small = await openDoc(cdp, 'small-doc.md', { expectHeadings: 5, timeoutMs: 20000 })
    await sleepMs(500)
    small = await st()
    // Small-doc is >1 screen tall: the code block and block math sit below the fold,
    // so lazy hydration must be given a short scroll pass before expecting them.
    for (let step = 0; step < 10; step++) {
      const atEnd = await ev('(() => { const sc = document.querySelector(\'[data-textpreview-body]\'); if (!sc) return true; const max = Math.max(0, sc.scrollHeight - sc.clientHeight); sc.scrollTop = Math.min(max, sc.scrollTop + Math.max(260, Math.round(sc.clientHeight * 0.6))); return sc.scrollTop >= max - 1 })()')
      await sleepMs(480)
      if (atEnd) break
    }
    await ev('(() => { const sc = document.querySelector(\'[data-textpreview-body]\'); if (sc) sc.scrollTop = 0; return true })()')
    await sleepMs(450)
    small = await st()
    { const sw = Date.now(); while (Date.now() - sw < 9000) { await sleepMs(350); small = await st(); const t = small.telemetry?.hydration; if (small.katex >= gtSmallMath && small.codeHighlighted >= 1 && t && t.queued > 0 && t.hydrated >= t.queued) break } }
    await sleepMs(400); small = await st()
    results.docSwitch = { small: { wallMs: Date.now() - t0, blocks: small.blocks, expectedBlocks: gtSmall.blocks.length, headings: small.headings, expectedHeadings: gtSmall.headings.length, codeBlocks: small.codeBlocks, expectedCode: gtSmall.blocks.filter(b => b.type === 'code').length, mathPlaceholders: small.mathPlaceholders, katex: small.katex, codeHighlighted: small.codeHighlighted, title: small.title, stats: small.stats, scrollTop: small.scroller.top } }
    check('small-doc switch: title + counts match parser (5 headings, 1 code, ' + gtSmallMath + ' math placeholders)', docMatches(small, 'small-doc.md') && small.blocks === gtSmall.blocks.length && small.headings === 5 && small.codeBlocks === 1 && small.mathPlaceholders === gtSmallMath, results.docSwitch.small)
    check('small-doc hydrated after idle (katex >= ' + gtSmallMath + ', code highlighted) + footer', small.katex >= gtSmallMath && small.katexErrors === 0 && small.codeHighlighted >= 1 && small.footer, { katex: small.katex, codeHighlighted: small.codeHighlighted, footer: small.footer, telemetry: small.telemetry?.hydration || null })
    await shot('11-small-doc.png')
    const t1 = Date.now()
    const long2 = await openDoc(cdp, 'long-doc.md', { expectHeadings: 163, timeoutMs: 30000 }).catch(async () => { await ensureWorkspaceFiles(cdp, ['long-doc.md']); return openDoc(cdp, 'long-doc.md', { expectHeadings: 163, timeoutMs: 30000 }) })
    await sleepMs(500)
    const s = await st()
    results.docSwitch.longAgain = { wallMs: Date.now() - t1, blocks: s.blocks, headings: s.headings, title: s.title, readerNodes: s.readerNodes, dock: s.dock }
    check('switch back to long-doc: 878 blocks / 163 headings / dock present', docMatches(s, 'long-doc.md') && s.blocks === gtLong.blocks.length && s.headings === 163 && s.dock.length === 4, results.docSwitch.longAgain)
    check('no stale overlay/panel after doc switches', s.panels.length === 0, { panels: s.panels })
  })

  /* ───────────── 8. narrow layout ───────────── */
  await section('8. Narrow viewport (820×900) layout', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 820, height: 900, deviceScaleFactor: 1, mobile: false })
    await sleepMs(900)
    const s = await st()
    const dims = await ev('(() => ({ inner: [innerWidth, innerHeight], docScroll: document.documentElement.scrollWidth, bodyScroll: document.body.scrollWidth, reader: (() => { const r = document.querySelector("[data-v2-reader]"); const b = r.getBoundingClientRect(); return { left: Math.round(b.left), width: Math.round(b.width) } })() }))()')
    results.narrow = { ...dims, blocks: s.blocks, headings: s.headings }
    check('narrow viewport keeps reader usable, no horizontal overflow', dims.inner[0] === 820 && dims.reader.width > 300 && dims.docScroll <= 820 + 1, dims)
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = 0; await new Promise(r => setTimeout(r, 450)); return true })()')
    await shot('12-narrow-820.png')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await sleepMs(700)
    await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); sc.scrollTop = 0; await new Promise(r => setTimeout(r, 400)); return true })()')
    await shot('13-restored-1440.png')
  })

  /* ───────────── 9. final error audit ───────────── */
  await section('9. Page errors / final state', async () => {
    const s = await st()
    results.finalState = { reader: s.reader, title: s.title, blocks: s.blocks, headings: s.headings, theme: s.theme, font: s.font, rootVars: s.rootVars, readerNodes: s.readerNodes, domNodes: s.domNodes, panels: s.panels, scrollTop: s.scroller.top }
    check('zero page/console/log errors during entire functional pass', pageErrors.length === 0, pageErrors.slice(0, 8))
    check('final state clean: long-doc, paper, 17px sans, no panels', s.blocks === gtLong.blocks.length && s.headings === 163 && s.theme === 'paper' && s.font === 'sans' && s.rootVars?.fontSize === '17px' && s.panels.length === 0, results.finalState)
  })
} catch (e) {
  console.log('FATAL ' + (e.stack || e)); checks.push({ name: 'fatal', ok: false, detail: String(e.message || e) })
} finally {
  // cleanup fixture / settings even on failure
  try { copyFileSync(FIXTURES + '/stream-seed.md', FIXTURES + '/stream-doc.md') } catch {}
  try { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }) } catch {}
  const passed = checks.filter(c => c.ok).length; const failed = checks.length - passed
  results.finishedAt = new Date().toISOString(); results.checks = checks; results.passed = passed; results.failed = failed; results.pageErrors = pageErrors; results.navEvents = navEvents
  writeFileSync(OUT + '/functional.json', JSON.stringify(results, null, 1))
  const md = ['# v2 functional verification — ' + results.startedAt, '', 'Build: lib/client.js ' + results.plugin.libBytes + ' B sha256 ' + results.plugin.sha256, '', 'Result: **' + passed + ' passed, ' + failed + ' failed**, pageErrors=' + pageErrors.length, '', '| Check | Result | Detail |', '| --- | --- | --- |', ...checks.map(c => '| ' + c.name.replace(/\|/g, '/') + ' | ' + (c.ok ? 'PASS' : '**FAIL**') + ' | ' + (c.detail === undefined || c.detail === null ? '' : JSON.stringify(c.detail).replace(/\|/g, '/').slice(0, 240)) + ' |')].join('\n')
  writeFileSync(OUT + '/functional.md', md)
  console.log('\nSUMMARY: ' + passed + ' passed, ' + failed + ' failed; pageErrors=' + pageErrors.length + '; out=' + OUT)
  cdp.close()
  if (failed > 0) process.exitCode = 1
}
