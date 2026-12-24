/**
 * v2 real-UI performance benchmark (isolated DSH Web on :59650 + headless Edge :9350).
 * Scenarios: cold-open, soft-open, native wheel burst/rapid (plain + outline open).
 * Writes per-rep JSON + summary.json/summary.md under BENCH_OUT_DIR.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { connect, BENCH_ROOT, PAGE_PORT, DSH_PORT, sha256, sleep, dismissOverlays, ensureWorkspaceFiles, state, docMatches, openDoc, closeDocTab, metricsSnapshot, pickMetrics, deltaMetrics, stat, saveJson, round, pageResetScroll } from './bench-lib.mjs'

const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const OUT = process.env.BENCH_OUT_DIR ?? BENCH_ROOT + '/out/run-' + STAMP
const REPS = Math.max(1, Number(process.env.BENCH_REPS ?? 3))
const SETTLE_MS = Number(process.env.BENCH_SETTLE_MS ?? 900)
const WARMUP = process.env.BENCH_WARMUP !== '0'
const PLUGIN = { dir: 'D:/dsh_reading_v2', libBytes: existsSync('D:/dsh_reading_v2/lib/client.js') ? readFileSync('D:/dsh_reading_v2/lib/client.js').length : null, libSha256: existsSync('D:/dsh_reading_v2/lib/client.js') ? sha256(readFileSync('D:/dsh_reading_v2/lib/client.js')) : null }
mkdirSync(OUT + '/screenshots', { recursive: true })

const SCENARIOS = {
  'cold-open': { kind: 'cold', title: 'Cold open long-doc (full page reload, tab restored)' },
  'soft-open': { kind: 'soft', title: 'Soft open long-doc (no reload; close/reopen from file tree)' },
  'wheel-burst': { kind: 'wheel', doc: 'long-doc.md', pattern: 'burst', outline: false, title: '5s native wheel burst (plain, long-doc)' },
  'wheel-rapid': { kind: 'wheel', doc: 'long-doc.md', pattern: 'rapid', outline: false, title: '5s native wheel rapid (plain, long-doc)' },
  'wheel-outline-burst': { kind: 'wheel', doc: 'long-doc.md', pattern: 'burst', outline: true, title: '5s native wheel burst (outline open)' },
  'wheel-outline-rapid': { kind: 'wheel', doc: 'long-doc.md', pattern: 'rapid', outline: true, title: '5s native wheel rapid (outline open)' },
}
const DEFAULT_SCENARIOS = ['cold-open', 'soft-open', 'wheel-burst', 'wheel-rapid', 'wheel-outline-burst', 'wheel-outline-rapid']
const wanted = (process.env.BENCH_SCENARIOS ?? DEFAULT_SCENARIOS.join(',')).split(',').map(s => s.trim()).filter(Boolean)
for (const n of wanted) if (!SCENARIOS[n]) throw new Error('unknown scenario ' + n)

/* ───────────── wheel patterns (identical to archived live benchmark) ───────────── */
const WHEEL_BURSTS = [
  [1800, 1800, 1800], [-1200, -1200, -1200], [2000, 2000, 2000], [-1400, -1400, -1400],
  [2200, 2200, 2200], [-1600, -1600, -1600], [2400, 2400, 2400], [-1800, -1800, -1800],
  [2400, 2400, 2400], [-1600, -1600, -1600], [2600, 2600, 2600], [-2000, -2000, -2000],
]
const WHEEL_EVENTS = []
WHEEL_BURSTS.forEach((burst, bi) => burst.forEach((dy, j) => WHEEL_EVENTS.push({ at: 80 + bi * 360 + j * 45, dy, burst: bi })))
const RAPID_EVENTS = []
for (let i = 0; i < 40; i += 1) RAPID_EVENTS.push({ at: 80 + i * 90, dy: i % 2 === 0 ? 1600 : -1100, burst: 0 })
const WHEEL_PATTERNS = {
  burst: { name: 'burst', events: WHEEL_EVENTS, bursts: WHEEL_BURSTS.length, totalAbsPx: WHEEL_EVENTS.reduce((a, e) => a + Math.abs(e.dy), 0), expectedEndPx: WHEEL_EVENTS.reduce((a, e) => a + e.dy, 0) },
  rapid: { name: 'rapid', events: RAPID_EVENTS, bursts: 20, totalAbsPx: RAPID_EVENTS.reduce((a, e) => a + Math.abs(e.dy), 0), expectedEndPx: RAPID_EVENTS.reduce((a, e) => a + e.dy, 0) },
}
if (WHEEL_EVENTS.length !== 36 || WHEEL_PATTERNS.burst.expectedEndPx !== 11400 || RAPID_EVENTS.length !== 40 || WHEEL_PATTERNS.rapid.expectedEndPx !== 10000) throw new Error('wheel pattern invariant broken')

/* ───────────── page-side probes ───────────── */
function pageInitOpenProbe () {
  const O = window.__openProbe = { navStart: +performance.now().toFixed(1), readerAt: null, blocksFirstAt: null, headingsAt: null, katexAt: null, codeAt: null, fontAt: null, settledAt: null, blockCounts: [], lt: [], loaf: [], probeError: null }
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) O.lt.push({ start: +e.startTime.toFixed(1), dur: +e.duration.toFixed(1) }) }).observe({ entryTypes: ['longtask'] }) } catch (e) {}
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) O.loaf.push({ start: +e.startTime.toFixed(1), dur: +e.duration.toFixed(1), blocking: +(e.blockingDuration || 0).toFixed(1) }) }).observe({ type: 'long-animation-frame' }) } catch (e) {}
  let stableKey = ''; let stableSince = 0; let done = false
  const tick = () => {
    const now = performance.now()
    try {
      const readers = [...document.querySelectorAll('[data-v2-reader]')]
      const r = readers.find(e => e.getClientRects().length) || readers[0]
      if (r) {
        if (O.readerAt == null) O.readerAt = +now.toFixed(1)
        const n = r.querySelectorAll('.v2-block').length
        if (n > 0 && O.blocksFirstAt == null) { O.blocksFirstAt = +now.toFixed(1); O.blockCounts.push({ t: O.blocksFirstAt, n }) }
        if (n > 0 && O.blockCounts.length < 40 && O.blockCounts[O.blockCounts.length - 1].n !== n) O.blockCounts.push({ t: +now.toFixed(1), n })
        const h = r.querySelectorAll('.v2-blocks h1,.v2-blocks h2,.v2-blocks h3,.v2-blocks h4,.v2-blocks h5,.v2-blocks h6').length
        if (h >= 163 && O.headingsAt == null) O.headingsAt = +now.toFixed(1)
        if (O.katexAt == null && r.querySelector('.katex')) O.katexAt = +now.toFixed(1)
        if (O.codeAt == null && r.querySelector('pre.v2-code code.hljs, pre.v2-code .hljs')) O.codeAt = +now.toFixed(1)
        if (O.fontAt == null && document.fonts.status === 'loaded') O.fontAt = +now.toFixed(1)
        const key = n + '|' + h + '|' + r.querySelectorAll('.katex').length + '|' + r.querySelectorAll('pre.v2-code code.hljs, pre.v2-code .hljs').length
        if (n > 0 && key !== stableKey) { stableKey = key; stableSince = now }
        if (n > 0 && h >= 163 && key === stableKey && now - stableSince >= 280 && document.fonts.status !== 'loading' && O.settledAt == null && !done) {
          done = true
          requestAnimationFrame(() => requestAnimationFrame(() => { O.settledAt = +performance.now().toFixed(1) }))
        }
      }
    } catch (e) { O.probeError = String(e && e.message || e) }
    if (!done) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

function pageArmSoftProbe (opts) {
  const target = String(opts.file || 'long-doc.md').toLowerCase()
  const minHeadings = Number(opts.headings || 163)
  const O = window.__openProbe = { soft: true, target, t0: +performance.now().toFixed(1), matchedAt: null, blocksAt: null, headingsAt: null, katexAt: null, codeAt: null, settledAt: null, blockCounts: [], lt: [], loaf: [], probeError: null }
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) O.lt.push({ start: +e.startTime.toFixed(1), dur: +e.duration.toFixed(1) }) }).observe({ entryTypes: ['longtask'] }) } catch (e) {}
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) O.loaf.push({ start: +e.startTime.toFixed(1), dur: +e.duration.toFixed(1), blocking: +(e.blockingDuration || 0).toFixed(1) }) }).observe({ type: 'long-animation-frame' }) } catch (e) {}
  let stableKey = ''; let stableSince = 0; let done = false
  const tick = () => {
    const now = performance.now()
    try {
      const readers = [...document.querySelectorAll('[data-v2-reader]')]
      const r = readers.find(e => e.getClientRects().length) || readers[0]
      if (r) {
        const title = (r.querySelector('.v2-title')?.innerText || '').toLowerCase()
        const url = (r.closest('[data-textpreview-url]')?.getAttribute('data-textpreview-url') || '').toLowerCase()
        const matched = title.includes(target) || url.includes(target)
        if (matched) {
          const rel = t => +(t - O.t0).toFixed(1)
          if (O.matchedAt == null) O.matchedAt = rel(now)
          const n = r.querySelectorAll('.v2-block').length
          if (n > 0 && O.blocksAt == null) { O.blocksAt = rel(now); O.blockCounts.push({ t: O.blocksAt, n }) }
          if (n > 0 && O.blockCounts.length < 40 && O.blockCounts[O.blockCounts.length - 1].n !== n) O.blockCounts.push({ t: rel(now), n })
          const h = r.querySelectorAll('.v2-blocks h1,.v2-blocks h2,.v2-blocks h3,.v2-blocks h4,.v2-blocks h5,.v2-blocks h6').length
          if (h >= minHeadings && O.headingsAt == null) O.headingsAt = rel(now)
          if (O.katexAt == null && r.querySelector('.katex')) O.katexAt = rel(now)
          if (O.codeAt == null && r.querySelector('pre.v2-code code.hljs, pre.v2-code .hljs')) O.codeAt = rel(now)
          const key = n + '|' + h + '|' + r.querySelectorAll('.katex').length + '|' + r.querySelectorAll('pre.v2-code code.hljs, pre.v2-code .hljs').length
          if (n > 0 && key !== stableKey) { stableKey = key; stableSince = now }
          if (n > 0 && h >= minHeadings && key === stableKey && now - stableSince >= 280 && document.fonts.status !== 'loading' && O.settledAt == null && !done) {
            done = true
            requestAnimationFrame(() => requestAnimationFrame(() => { O.settledAt = rel(performance.now()) }))
          }
        }
      }
    } catch (e) { O.probeError = String(e && e.message || e) }
    if (!done) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

function pageInstallWheelObservers () {
  const readers = [...document.querySelectorAll('[data-v2-reader]')]
  const r = readers.find(e => e.getClientRects().length) || readers[0]
  const sc = r ? (r.closest('[data-textpreview-body]') || document.querySelector('[data-textpreview-body]')) : null
  if (!r || !sc) throw new Error('missing reader/scroller for observers')
  const W = window.__wheel = { raf: [], rafT: [], lt: [], loaf: [], scrollEvents: 0, firstScrollAt: 0, lastScrollAt: 0, t0: 0, progressStyleMuts: 0, progressAriaMuts: 0, outlineActiveMuts: 0, outlineClassMuts: 0, hydrateAdds: [] }
  const now = () => +performance.now().toFixed(2)
  W.loafObs = new PerformanceObserver(list => { for (const e of list.getEntries()) W.loaf.push({ start: +e.startTime.toFixed(1), dur: +e.duration.toFixed(1), blocking: +(e.blockingDuration || 0).toFixed(1) }) })
  W.loafObs.observe({ type: 'long-animation-frame', buffered: false })
  W.ltObs = new PerformanceObserver(list => { for (const e of list.getEntries()) W.lt.push({ start: +e.startTime.toFixed(1), dur: +e.duration.toFixed(1) }) })
  W.ltObs.observe({ entryTypes: ['longtask'] })
  let on = true; let last = performance.now()
  window.__wheelStop = () => { on = false }
  const tick = t => { if (!on) return; W.raf.push(+(t - last).toFixed(1)); W.rafT.push(+t.toFixed(1)); last = t; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  const onScroll = () => { const t = now(); W.scrollEvents++; if (!W.firstScrollAt) W.firstScrollAt = t; W.lastScrollAt = t }
  sc.addEventListener('scroll', onScroll, { passive: true })
  const seen = new WeakSet()
  r.querySelectorAll('.katex, .hljs, .v2-copy').forEach(e => seen.add(e))
  const handle = list => {
    const t = now()
    for (const m of list) {
      const tgt = m.target.nodeType === 1 ? m.target : m.target.parentElement
      if (tgt && tgt.closest) {
        if (tgt.closest('.v2-progress-fill')) { if (m.type === 'attributes' && m.attributeName === 'style') W.progressStyleMuts++ }
        else if (tgt.closest('.v2-progress')) { if (m.type === 'attributes' && m.attributeName === 'aria-valuenow') W.progressAriaMuts++ }
        const oi = tgt.closest('.v2-outline-item')
        if (oi) { if (m.type === 'attributes' && m.attributeName === 'class') W.outlineClassMuts++; if (m.type === 'attributes' && m.attributeName === 'aria-current') W.outlineActiveMuts++ }
      }
      if (m.type === 'childList') {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue
          const found = (n.matches && n.matches('.katex, .hljs, .v2-copy')) ? [n] : [...(n.querySelectorAll ? n.querySelectorAll('.katex, .hljs, .v2-copy') : [])]
          for (const el of found) if (!seen.has(el)) { seen.add(el); W.hydrateAdds.push(+t.toFixed(1)) }
        }
      }
    }
  }
  W.mo = new MutationObserver(handle)
  W.mo.observe(r, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'aria-valuenow', 'aria-current'] })
  const progress = document.querySelector('.v2-progress'); if (progress) W.mo.observe(progress, { subtree: true, attributes: true, attributeFilter: ['style', 'aria-valuenow'] })
  const outlineList = document.querySelector('.v2-panel[data-v2-panel="outline"]'); if (outlineList) W.mo.observe(outlineList, { subtree: true, attributes: true, attributeFilter: ['class', 'aria-current'] })
  W.initial = {
    scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight,
    blocks: r.querySelectorAll('.v2-block').length, headings: r.querySelectorAll('.v2-blocks h1,.v2-blocks h2,.v2-blocks h3,.v2-blocks h4,.v2-blocks h5,.v2-blocks h6').length,
    katex: r.querySelectorAll('.katex').length, codeBlocks: r.querySelectorAll('pre.v2-code').length, codeHighlighted: r.querySelectorAll('pre.v2-code code.hljs, pre.v2-code .hljs').length, copyButtons: r.querySelectorAll('.v2-copy').length,
    domNodes: document.getElementsByTagName('*').length, readerNodes: r.getElementsByTagName('*').length, outlineOpen: !!document.querySelector('.v2-panel[data-v2-panel="outline"]'), outlineActive: [...document.querySelectorAll('.v2-outline-item.is-active')].map(e => e.getAttribute('data-v2-heading-id')),
  }
  return W.initial
}

function pageWheelTarget () {
  const sc = [...document.querySelectorAll('[data-textpreview-body]')].find(e => e.getClientRects().length)
  const r = [...document.querySelectorAll('[data-v2-reader]')].find(e => e.getClientRects().length)
  if (!sc || !r) return null
  const s = sc.getBoundingClientRect()
  const cands = []
  for (const fy of [0.4, 0.5, 0.6, 0.3, 0.7, 0.2, 0.8]) for (const fx of [0.35, 0.45, 0.5, 0.3, 0.55, 0.4, 0.25, 0.6]) cands.push([s.left + s.width * fx, s.top + s.height * fy])
  for (const b of [...r.querySelectorAll('.v2-block')].slice(0, 14)) {
    const br = b.getBoundingClientRect()
    if (br.height < 8 || br.bottom < s.top + 40 || br.top > s.bottom - 40) continue
    for (const fy of [0.4, 0.6, 0.3, 0.7]) cands.push([br.left + Math.min(br.width * 0.35, 260), br.top + br.height * fy])
  }
  for (const [x, y] of cands) {
    if (x < 4 || y < 4 || x > innerWidth - 4 || y > innerHeight - 4) continue
    const el = document.elementFromPoint(x, y)
    if (!el) continue
    if (el.closest('.v2-panel, .v2-dock, .v2-toast, .v2-progress, [role=dialog]')) continue
    if (!sc.contains(el) || !el.closest('.v2-block')) continue
    const block = el.closest('.v2-block')
    return { x: Math.round(x), y: Math.round(y), tag: el.tagName, cls: String(el.className || '').slice(0, 60), blockIndex: block.getAttribute('data-v2-block-index'), blockType: block.getAttribute('data-v2-type'), scrollerRect: { left: +s.left.toFixed(1), top: +s.top.toFixed(1), width: +s.width.toFixed(1), height: +s.height.toFixed(1) } }
  }
  return null
}

function pageMarkStart () { window.__wheel.t0 = +performance.now().toFixed(2); return window.__wheel.t0 }

function pageFinishWheel () {
  const W = window.__wheel
  const endAt = +performance.now().toFixed(2)
  if (window.__wheelStop) window.__wheelStop()
  W.mo.disconnect(); W.loafObs.disconnect(); W.ltObs.disconnect()
  const sc = document.querySelector('[data-textpreview-body]')
  const readers = [...document.querySelectorAll('[data-v2-reader]')]
  const r = readers.find(e => e.getClientRects().length) || readers[0]
  const t0 = W.t0 || 0
  const lastScrollAt = W.lastScrollAt || 0
  const samples = W.rafT.map((t, i) => ({ t, d: W.raf[i] })).filter(x => x.t >= t0 - 1 && x.t <= endAt + 1)
  const during = samples.filter(x => !lastScrollAt || x.t <= lastScrollAt + 60)
  const ltIn = W.lt.filter(e => e.start >= t0 - 1 && e.start <= endAt + 1)
  const loafIn = W.loaf.filter(e => e.start >= t0 - 1 && e.start <= endAt + 1)
  const adds = W.hydrateAdds
  return {
    window: { t0, endAt, wallMs: +(endAt - t0).toFixed(1), firstScrollAt: W.firstScrollAt, lastScrollAt, scrollEvents: W.scrollEvents },
    scroll: { startTop: W.initial.scrollTop, endTop: +sc.scrollTop.toFixed(1), delta: +(sc.scrollTop - W.initial.scrollTop).toFixed(1), scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight, max: Math.max(0, sc.scrollHeight - sc.clientHeight), codeHighlightedBefore: W.initial.codeHighlighted, codeHighlightedAfter: r.querySelectorAll('pre.v2-code code.hljs, pre.v2-code .hljs').length, katexBefore: W.initial.katex, katexAfter: r.querySelectorAll('.katex').length, copyButtonsAfter: r.querySelectorAll('.v2-copy').length, hydrateAdds: adds.length, hydrateAddsDuring: adds.filter(t => t <= lastScrollAt + 60).length, hydrateAddsAfter: adds.filter(t => t > lastScrollAt + 60).length, firstHydrateAt: adds.length ? adds[0] : null, hydrateAddsTimes: adds },
    rafSamples: samples,
    duringSamples: during,
    longtasks: { count: ltIn.length, totalMs: +ltIn.reduce((a, e) => a + e.dur, 0).toFixed(1), maxMs: ltIn.length ? Math.max(...ltIn.map(e => e.dur)) : 0, entries: ltIn },
    loaf: { count: loafIn.length, totalMs: +loafIn.reduce((a, e) => a + e.dur, 0).toFixed(1), blockingMs: +loafIn.reduce((a, e) => a + e.blocking, 0).toFixed(1), maxMs: loafIn.length ? Math.max(...loafIn.map(e => e.dur)) : 0, entries: loafIn },
    progress: { styleMuts: W.progressStyleMuts, ariaMuts: W.progressAriaMuts, valuenow: document.querySelector('.v2-progress')?.getAttribute('aria-valuenow') ?? null, transform: document.querySelector('.v2-progress-fill')?.style.transform ?? null },
    outline: { activeMuts: W.outlineActiveMuts, classMuts: W.outlineClassMuts, initialActive: W.initial.outlineActive, finalActive: [...document.querySelectorAll('.v2-outline-item.is-active')].map(e => e.getAttribute('data-v2-heading-id')), finalActiveText: [...document.querySelectorAll('.v2-outline-item.is-active')].map(e => (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 70)) },
    after: { blocks: r.querySelectorAll('.v2-block').length, domNodes: document.getElementsByTagName('*').length, readerNodes: r.getElementsByTagName('*').length, outlineOpen: !!document.querySelector('.v2-panel[data-v2-panel="outline"]'), katex: r.querySelectorAll('.katex').length, codeHighlighted: r.querySelectorAll('pre.v2-code code.hljs, pre.v2-code .hljs').length, copyButtons: r.querySelectorAll('.v2-copy').length },
    initial: W.initial,
  }
}

/* ───────────── Node-side scenario runners ───────────── */
let cdp; let pageErrors
const sleepMs = ms => sleep(ms)

async function dismissAndReady () {
  await dismissOverlays(cdp)
  if (!(await ensureWorkspaceFiles(cdp))) throw new Error('workspace files pane not available')
}

async function openLongDoc (extra = {}) {
  return openDoc(cdp, 'long-doc.md', { expectHeadings: 163, ...extra })
}

async function prepWheelScenario (scenario) {
  await dismissAndReady()
  const opened = await openLongDoc()
  await sleepMs(400)
  if (scenario.outline) {
    let open = false
    for (let i = 0; i < 20 && !open; i++) {
      await cdp.evaluate('(() => { const b = document.querySelector(".v2-dock-btn[data-v2-action=\\"outline\\"]"); if (b) { b.click(); return true } return false })()').catch(() => {})
      await sleepMs(150)
      open = await cdp.evaluate('!!document.querySelector(".v2-panel[data-v2-panel=\\"outline\\"]")').catch(() => false)
    }
    if (!open) throw new Error('outline panel did not open')
    await sleepMs(350)
  }
  await cdp.evaluate('(' + pageResetScroll.toString() + ')()')
  await sleepMs(650)
  return opened
}

async function runCold (scenario, rep) {
  pageErrors.length = 0
  await dismissAndReady()
  await openLongDoc()
  await sleepMs(500)
  await cdp.evaluate('(' + pageResetScroll.toString() + ')()')
  await sleepMs(500)
  const t0 = Date.now()
  let loadWall = null
  const offLoad = cdp.on('Page.loadEventFired', () => { loadWall = Date.now() - t0 })
  await cdp.send('Page.reload', { ignoreCache: false })
  let probe = null
  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    await sleepMs(45)
    try { probe = await cdp.evaluate('window.__openProbe ? JSON.parse(JSON.stringify(window.__openProbe)) : null') } catch { continue }
    if (probe && probe.settledAt != null) break
  }
  const fallback = !probe || probe.settledAt == null
  if (fallback) { await sleepMs(800); probe = await cdp.evaluate('window.__openProbe ? JSON.parse(JSON.stringify(window.__openProbe)) : null').catch(() => probe) }
  const wallMs = Date.now() - t0
  offLoad()
  await dismissOverlays(cdp)
  await sleepMs(120)
  const stateAfter = await state(cdp)
  const metrics = pickMetrics(await metricsSnapshot(cdp))
  const resources = await cdp.evaluate('performance.getEntriesByType("resource").filter(e => e.name.includes("plugins") || e.name.includes("better-markdown") || e.name.includes("assets/index")).map(e => ({ name: e.name.split("127.0.0.1:59650").pop().slice(0, 100), dur: Math.round(e.duration), size: e.transferSize, start: Math.round(e.startTime) }))').catch(() => [])
  const run = {
    label: 'v2', scenario: 'cold-open', rep, at: new Date().toISOString(), plugin: PLUGIN, viewport: stateAfter.inner, mode: 'cold',
    timing: { wallMs, loadWallMs: loadWall, probe, fallback },
    state: stateAfter, metrics, pageErrors: pageErrors.slice(0, 20), resources,
  }
  run.brief = 'cold#' + rep + ': wall=' + wallMs + 'ms load=' + loadWall + 'ms | readerAt=' + probe?.readerAt + ' blocksAt=' + probe?.blocksFirstAt + ' headingsAt=' + probe?.headingsAt + ' katexAt=' + probe?.katexAt + ' codeAt=' + probe?.codeAt + ' settledAt=' + probe?.settledAt + ' | LT=' + (probe?.lt?.length ?? '?') + ' LoAF=' + (probe?.loaf?.length ?? '?') + ' | blocks=' + stateAfter.blocks + ' headings=' + stateAfter.headings + ' katex=' + stateAfter.katex + ' code=' + stateAfter.codeHighlighted + '/' + stateAfter.codeBlocks + ' | layouts=' + metrics.layouts + ' layoutMs=' + metrics.layoutMs + ' scriptMs=' + metrics.scriptMs + ' nodes=' + metrics.nodes + ' heap=' + metrics.heapMB + 'MB | errors=' + pageErrors.length
  saveJson(OUT + '/cold-open-rep' + rep + '.json', run)
  if (rep === 1) { try { writeFileSync(OUT + '/screenshots/01-cold-open.png', await cdp.screenshot()) } catch {} }
  return run
}

async function runSoft (scenario, rep) {
  pageErrors.length = 0
  await dismissAndReady()
  await openLongDoc()
  await sleepMs(350)
  const closed = await closeDocTab(cdp, 'long-doc.md')
  await sleepMs(350)
  if (closed) {
    try { await openDoc(cdp, 'small-doc.md', { expectHeadings: 5 }) } catch (e) { await dismissAndReady(); await cdp.evaluate('(() => { const b = [...document.querySelectorAll("button")].find(e => (e.innerText || "").trim() === "small-doc.md"); if (b) { b.click(); return true } return false })()'); await sleepMs(800) }
  } else {
    try { await openDoc(cdp, 'small-doc.md', { expectHeadings: 5 }) } catch (e) {}
  }
  await sleepMs(500)
  const pre = await state(cdp)
  if (pre.reader && docMatches(pre, 'long-doc.md')) {
    await cdp.send('Page.reload', { ignoreCache: false })
    await sleepMs(3600)
    await dismissAndReady()
    await openDoc(cdp, 'small-doc.md', { expectHeadings: 5 }).catch(() => {})
    await sleepMs(450)
  }
  await dismissAndReady()
  await sleepMs(150)
  const before = pickMetrics(await metricsSnapshot(cdp))
  await cdp.evaluate('(' + pageArmSoftProbe.toString() + ')(' + JSON.stringify({ file: 'long-doc.md', headings: 163 }) + ')')
  const t0 = Date.now()
  const clicked = await cdp.evaluate('(() => { const t = [...document.querySelectorAll("[role=tab]")].find(e => (e.innerText || "").replace(/\s+/g, " ").trim() === "long-doc.md"); if (t) { t.click(); return "tab" } const b = [...document.querySelectorAll("button")].find(e => (e.innerText || "").trim() === "long-doc.md"); if (b) { b.click(); return "file" } return null })()')
  if (!clicked) throw new Error('could not click long-doc for soft open')
  let probe = null
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    await sleepMs(35)
    try { probe = await cdp.evaluate('window.__openProbe ? JSON.parse(JSON.stringify(window.__openProbe)) : null') } catch { continue }
    if (probe && probe.settledAt != null) break
  }
  const wallMs = Date.now() - t0
  const stateAfter = await state(cdp)
  const after = pickMetrics(await metricsSnapshot(cdp))
  const run = {
    label: 'v2', scenario: 'soft-open', rep, at: new Date().toISOString(), plugin: PLUGIN, viewport: stateAfter.inner, mode: 'soft',
    timing: { wallMs, clickTarget: clicked, closedLongDocTab: closed, probe, fallback: !probe || probe.settledAt == null },
    beforeMetrics: before, afterMetrics: after, metrics: deltaMetrics(before, after), state: stateAfter, pageErrors: pageErrors.slice(0, 20),
  }
  const pr = probe || {}
  run.brief = 'soft#' + rep + ': wall=' + wallMs + 'ms (' + clicked + ') matched=' + pr.matchedAt + ' blocks=' + pr.blocksAt + ' headings=' + pr.headingsAt + ' katex=' + pr.katexAt + ' settled=' + pr.settledAt + ' | blocks=' + stateAfter.blocks + ' headings=' + stateAfter.headings + ' | layouts=' + run.metrics.layouts + ' layoutMs=' + run.metrics.layoutMs + ' scriptMs=' + run.metrics.scriptMs + ' styleMs=' + run.metrics.styleMs + ' nodes=' + after.nodes + ' | errors=' + pageErrors.length
  saveJson(OUT + '/soft-open-rep' + rep + '.json', run)
  return run
}

async function runWheel (scenario, rep) {
  pageErrors.length = 0
  const opened = await prepWheelScenario(scenario)
  const diagCss = process.env.BENCH_DIAG_CSS || ''
  if (diagCss) {
    await cdp.evaluate('(() => { let s = document.getElementById("bench-diag"); if (!s) { s = document.createElement("style"); s.id = "bench-diag"; document.head.appendChild(s) } s.textContent = ' + JSON.stringify(diagCss) + '; return true })()')
    await sleepMs(350)
  }
  const initial = await cdp.evaluate('(' + pageInstallWheelObservers.toString() + ')()')
  await sleepMs(260)
  const target = await cdp.evaluate('(' + pageWheelTarget.toString() + ')()')
  if (!target) throw new Error('no safe wheel target in scroller')
  const pat = WHEEL_PATTERNS[scenario.pattern]
  const before = pickMetrics(await metricsSnapshot(cdp))
  await sleepMs(120)
  await cdp.evaluate('(' + pageMarkStart.toString() + ')()')
  const dispatchLog = []
  const wallStart = Date.now()
  for (const ev of pat.events) {
    const wait = wallStart + ev.at - Date.now()
    if (wait > 0) await sleepMs(wait)
    const t = Date.now() - wallStart
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: target.x, y: target.y, deltaX: 0, deltaY: ev.dy, modifiers: 0, pointerType: 'mouse' })
    dispatchLog.push({ atMs: t, dy: ev.dy, burst: ev.burst })
  }
  const lastDispatchAtMs = Date.now() - wallStart
  await sleepMs(45)
  const mid = pickMetrics(await metricsSnapshot(cdp))
  await sleepMs(Math.max(0, SETTLE_MS - 45))
  const measured = await cdp.evaluate('(' + pageFinishWheel.toString() + ')()')
  const telemetry = await cdp.evaluate('(() => { const t = window.__V2_BENCH__; if (!t) return null; try { return typeof t.snapshot === "function" ? t.snapshot() : JSON.parse(JSON.stringify(t)) } catch (e) { return null } })()').catch(() => null)
  const after = pickMetrics(await metricsSnapshot(cdp))
  const stateAfter = await state(cdp)
  const delta = deltaMetrics(before, after)
  const duringMetrics = deltaMetrics(before, mid)
  const lastScrollAt = measured.window.lastScrollAt || 0
  const sumLt = arr => ({ count: arr.length, totalMs: round(arr.reduce((a, e) => a + e.dur, 0)), maxMs: round(arr.reduce((a, e) => Math.max(a, e.dur), 0)) })
  const sumLoaf = arr => ({ count: arr.length, totalMs: round(arr.reduce((a, e) => a + e.dur, 0)), blockingMs: round(arr.reduce((a, e) => a + (e.blocking || 0), 0)), maxMs: round(arr.reduce((a, e) => Math.max(a, e.dur), 0)) })
  const ltDuring = measured.longtasks.entries.filter(e => e.start <= lastScrollAt + 60)
  const ltAfter = measured.longtasks.entries.filter(e => e.start > lastScrollAt + 60)
  const loafDuring = measured.loaf.entries.filter(e => e.start <= lastScrollAt + 60)
  const loafAfter = measured.loaf.entries.filter(e => e.start > lastScrollAt + 60)
  const phaseSplit = {
    during: { layouts: duringMetrics.layouts, layoutMs: duringMetrics.layoutMs, styleMs: duringMetrics.styleMs, scriptMs: duringMetrics.scriptMs, taskMs: duringMetrics.taskMs, longtasks: sumLt(ltDuring), loaf: sumLoaf(loafDuring), hydrateAdds: measured.scroll.hydrateAddsDuring },
    after: { layouts: delta.layouts - duringMetrics.layouts, layoutMs: round(delta.layoutMs - duringMetrics.layoutMs), styleMs: round(delta.styleMs - duringMetrics.styleMs), scriptMs: round(delta.scriptMs - duringMetrics.scriptMs), taskMs: round(delta.taskMs - duringMetrics.taskMs), longtasks: sumLt(ltAfter), loaf: sumLoaf(loafAfter), hydrateAdds: measured.scroll.hydrateAddsAfter },
  }
  const rafAll = stat(measured.rafSamples.map(x => x.d))
  const rafDuring = stat(measured.duringSamples.map(x => x.d))
  const moved = measured.scroll.endTop - measured.scroll.startTop
  const run = {
    label: 'v2', scenario: scenario.name || (scenario.outline ? 'wheel-outline-' + scenario.pattern : 'wheel-' + scenario.pattern), rep, at: new Date().toISOString(), plugin: PLUGIN, viewport: stateAfter.inner, mode: 'wheel', outline: !!scenario.outline, diagCss,
    pattern: { profile: pat.name, events: pat.events.length, bursts: pat.bursts, totalAbsPx: pat.totalAbsPx, expectedEndPx: pat.expectedEndPx, firstAtMs: pat.events[0].at, lastAtMs: pat.events[pat.events.length - 1].at, settleMs: SETTLE_MS, target, dispatched: dispatchLog.length, lastDispatchAtMs, moved, expectedMoved: pat.expectedEndPx },
    initialState: opened, observerInitial: initial, beforeMetrics: before, midMetrics: mid, afterMetrics: after, metrics: delta, duringMetrics, phaseSplit,
    raf: { all: rafAll, duringScroll: rafDuring },
    measured, state: stateAfter, telemetry, pageErrors: pageErrors.slice(0, 20),
  }
  const m = measured
  run.brief = 'v2/' + run.scenario + '#' + rep + ': moved=' + moved + '/' + pat.expectedEndPx + ' ev=' + m.window.scrollEvents + ' | rAF p50=' + rafAll.p50 + ' p95=' + rafAll.p95 + ' p99=' + rafAll.p99 + ' max=' + rafAll.max + ' >50=' + rafAll.over50 + ' (during p99=' + rafDuring.p99 + ' max=' + rafDuring.max + ') | LT=' + m.longtasks.count + '/' + m.longtasks.totalMs + 'ms max=' + m.longtasks.maxMs + ' | LoAF=' + m.loaf.count + '/' + m.loaf.totalMs + 'ms max=' + m.loaf.maxMs + ' | script=' + delta.scriptMs + ' layout=' + delta.layoutMs + ' style=' + delta.styleMs + ' task=' + delta.taskMs + ' layouts=' + delta.layouts + ' styles=' + delta.styles + ' | nodes=' + after.nodes + ' (+' + delta.nodesDelta + ') heap=' + after.heapMB + 'MB | hydrateAdds=' + m.scroll.hydrateAdds + ' code=' + m.scroll.codeHighlightedBefore + '->' + m.scroll.codeHighlightedAfter + ' katex=' + m.scroll.katexBefore + '->' + m.scroll.katexAfter + ' | progress style=' + m.progress.styleMuts + ' aria=' + m.progress.ariaMuts + ' outlineActive=' + (m.outline.finalActive.join(',') || '-') + ' | during[layout=' + phaseSplit.during.layouts + '/' + phaseSplit.during.layoutMs + 'ms style=' + phaseSplit.during.styleMs + ' LT=' + phaseSplit.during.longtasks.count + '/' + phaseSplit.during.longtasks.totalMs + ' hyd=' + phaseSplit.during.hydrateAdds + '] after[layout=' + phaseSplit.after.layouts + '/' + phaseSplit.after.layoutMs + 'ms style=' + phaseSplit.after.styleMs + ' LT=' + phaseSplit.after.longtasks.count + '/' + phaseSplit.after.longtasks.totalMs + ' hyd=' + phaseSplit.after.hydrateAdds + '] | tel[queued=' + (telemetry?.hydration?.queued ?? '?') + ' hydrated=' + (telemetry?.hydration?.hydrated ?? '?') + ' slices=' + (telemetry?.hydration?.slices ?? '?') + ' maxSlice=' + (telemetry?.hydration?.maxSliceMs ?? '?') + ' idleMs=' + (telemetry?.hydration?.idleMs ?? '?') + ' lastHyd=' + (telemetry?.hydration?.lastHydratedAt ?? '?') + ' lastScroll=' + (telemetry?.scroll?.lastAt ?? '?') + '] | errors=' + pageErrors.length
  saveJson(OUT + '/' + run.scenario + '-rep' + rep + '.json', run)
  return run
}

async function runScenario (scenarioName, rep) {
  const scenario = SCENARIOS[scenarioName]
  if (scenario.kind !== 'cold') {
    await cdp.send('Page.reload', { ignoreCache: false })
    await sleepMs(120)
    const bootDeadline = Date.now() + 25000
    while (Date.now() < bootDeadline) {
      await sleepMs(120)
      const ok = await cdp.evaluate('(() => !!document.querySelector(".v2-dock-btn, [role=tab], .v2-reader, .v2-empty") || document.readyState === "complete")()').catch(() => false)
      if (ok) break
    }
    await sleepMs(1600)
    await dismissAndReady()
    await sleepMs(250)
  }
  if (scenario.kind === 'cold') return runCold(scenario, rep)
  if (scenario.kind === 'soft') return runSoft(scenario, rep)
  return runWheel(scenario, rep)
}

function aggregate (runs) {
  const scenarios = {}
  const med = arr => { const v = arr.filter(x => Number.isFinite(x)).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null }
  const mins = arr => { const v = arr.filter(x => Number.isFinite(x)); return v.length ? Math.min(...v) : null }
  const maxs = arr => { const v = arr.filter(x => Number.isFinite(x)); return v.length ? Math.max(...v) : null }
  for (const name of wanted) {
    const list = runs.filter(r => r.scenario === name && !r.failed)
    if (!list.length) { scenarios[name] = { failed: true }; continue }
    const pick = fn => list.map(fn)
    if (SCENARIOS[name].kind === 'cold' || SCENARIOS[name].kind === 'soft') {
      const probeMarks = list.map(r => r.timing.probe || {})
      scenarios[name] = {
        n: list.length,
        wallMs: { values: pick(r => r.timing.wallMs), median: med(pick(r => r.timing.wallMs)) },
        readerAtMs: { values: probeMarks.map(p => p.readerAt ?? p.matchedAt ?? null), median: med(probeMarks.map(p => p.readerAt ?? p.matchedAt)) },
        blocksAtMs: { values: probeMarks.map(p => p.blocksFirstAt ?? p.blocksAt ?? null), median: med(probeMarks.map(p => p.blocksFirstAt ?? p.blocksAt)) },
        headingsAtMs: { values: probeMarks.map(p => p.headingsAt), median: med(probeMarks.map(p => p.headingsAt)) },
        katexAtMs: { values: probeMarks.map(p => p.katexAt), median: med(probeMarks.map(p => p.katexAt)) },
        codeAtMs: { values: probeMarks.map(p => p.codeAt), median: med(probeMarks.map(p => p.codeAt)) },
        settledAtMs: { values: probeMarks.map(p => p.settledAt), median: med(probeMarks.map(p => p.settledAt)) },
        longtasksFromProbe: probeMarks.map(p => ({ count: p.lt?.length ?? null, totalMs: round((p.lt || []).reduce((a, e) => a + e.dur, 0)), maxMs: (p.lt || []).reduce((a, e) => Math.max(a, e.dur), 0) })),
        loafFromProbe: probeMarks.map(p => ({ count: p.loaf?.length ?? null, totalMs: round((p.loaf || []).reduce((a, e) => a + e.dur, 0)), maxMs: (p.loaf || []).reduce((a, e) => Math.max(a, e.dur), 0) })),
        loadWallMs: SCENARIOS[name].kind === 'cold' ? { values: pick(r => r.timing.loadWallMs), median: med(pick(r => r.timing.loadWallMs)) } : undefined,
        metrics: SCENARIOS[name].kind === 'cold'
          ? { layouts: med(pick(r => r.metrics.layouts)), layoutMs: med(pick(r => r.metrics.layoutMs)), styleMs: med(pick(r => r.metrics.styleMs)), scriptMs: med(pick(r => r.metrics.scriptMs)), nodes: med(pick(r => r.metrics.nodes)), heapMB: med(pick(r => r.metrics.heapMB)) }
          : { layouts: med(pick(r => r.metrics.layouts)), layoutMs: med(pick(r => r.metrics.layoutMs)), styleMs: med(pick(r => r.metrics.styleMs)), scriptMs: med(pick(r => r.metrics.scriptMs)), taskMs: med(pick(r => r.metrics.taskMs)), nodes: med(pick(r => r.afterMetrics.Nodes)), heapMB: med(pick(r => round((r.afterMetrics.JSHeapUsedSize || 0) / 1048576, 2))) },
        finalState: { blocks: med(pick(r => r.state.blocks)), headings: med(pick(r => r.state.headings)), katex: med(pick(r => r.state.katex)), codeHighlighted: med(pick(r => r.state.codeHighlighted)), codeBlocks: med(pick(r => r.state.codeBlocks)), domNodes: med(pick(r => r.state.domNodes)) },
        pageErrors: pick(r => r.pageErrors?.length ?? 0), fallbackReps: list.filter(r => r.timing.fallback).length,
      }
    } else {
      scenarios[name] = {
        n: list.length,
        moved: pick(r => r.pattern.moved), expectedMoved: pick(r => r.pattern.expectedEndPx), scrollEvents: pick(r => r.measured.window.scrollEvents),
        rafP50: { median: med(pick(r => r.raf.all.p50)), values: pick(r => r.raf.all.p50) },
        rafP95: { median: med(pick(r => r.raf.all.p95)), values: pick(r => r.raf.all.p95) },
        rafP99: { median: med(pick(r => r.raf.all.p99)), values: pick(r => r.raf.all.p99) },
        rafP99Min: mins(pick(r => r.raf.all.p99)), rafP99Max: maxs(pick(r => r.raf.all.p99)),
        rafMax: { median: med(pick(r => r.raf.all.max)), values: pick(r => r.raf.all.max) },
        rafOver50: { median: med(pick(r => r.raf.all.over50)), values: pick(r => r.raf.all.over50) }, rafOver100: { median: med(pick(r => r.raf.all.over100)), values: pick(r => r.raf.all.over100) },
        rafDuringP99: { median: med(pick(r => r.raf.duringScroll.p99)), values: pick(r => r.raf.duringScroll.p99) }, rafDuringMax: { median: med(pick(r => r.raf.duringScroll.max)), values: pick(r => r.raf.duringScroll.max) }, rafDuringOver50: { median: med(pick(r => r.raf.duringScroll.over50)), values: pick(r => r.raf.duringScroll.over50) }, rafDuringN: { median: med(pick(r => r.raf.duringScroll.n)) },
        ltCount: { median: med(pick(r => r.measured.longtasks.count)), values: pick(r => r.measured.longtasks.count) },
        ltTotalMs: { median: med(pick(r => r.measured.longtasks.totalMs)), values: pick(r => r.measured.longtasks.totalMs) },
        ltMaxMs: { median: med(pick(r => r.measured.longtasks.maxMs)), values: pick(r => r.measured.longtasks.maxMs) },
        loafCount: { median: med(pick(r => r.measured.loaf.count)), values: pick(r => r.measured.loaf.count) },
        loafTotalMs: { median: med(pick(r => r.measured.loaf.totalMs)), values: pick(r => r.measured.loaf.totalMs) },
        loafBlockingMs: { median: med(pick(r => r.measured.loaf.blockingMs)), values: pick(r => r.measured.loaf.blockingMs) },
        loafMaxMs: { median: med(pick(r => r.measured.loaf.maxMs)), values: pick(r => r.measured.loaf.maxMs) },
        scriptMs: { median: med(pick(r => r.metrics.scriptMs)), values: pick(r => r.metrics.scriptMs) },
        layoutMs: { median: med(pick(r => r.metrics.layoutMs)), values: pick(r => r.metrics.layoutMs) },
        styleMs: { median: med(pick(r => r.metrics.styleMs)), values: pick(r => r.metrics.styleMs) },
        taskMs: { median: med(pick(r => r.metrics.taskMs)), values: pick(r => r.metrics.taskMs) },
        layouts: { median: med(pick(r => r.metrics.layouts)), values: pick(r => r.metrics.layouts) }, layoutMax: maxs(pick(r => r.metrics.layouts)),
        styles: { median: med(pick(r => r.metrics.styles)), values: pick(r => r.metrics.styles) },
        nodesBefore: pick(r => r.observerInitial.domNodes), nodesAfter: pick(r => r.state.domNodes), metricsNodes: pick(r => r.afterMetrics.Nodes), nodesDelta: pick(r => r.metrics.nodesDelta), heapMB: pick(r => round((r.afterMetrics.JSHeapUsedSize || 0) / 1048576, 2)), heapMetricRaw: { values: pick(r => r.beforeMetrics.JSHeapUsedSize), after: pick(r => r.afterMetrics.JSHeapUsedSize) },
        progressStyleMuts: { median: med(pick(r => r.measured.progress.styleMuts)), values: pick(r => r.measured.progress.styleMuts) }, progressAriaMuts: { values: pick(r => r.measured.progress.ariaMuts) },
        outlineActiveMuts: pick(r => r.measured.outline.activeMuts), outlineClassMuts: pick(r => r.measured.outline.classMuts), outlineFinalActive: pick(r => r.measured.outline.finalActive), outlineFinalActiveText: pick(r => r.measured.outline.finalActiveText),
        hydrateAdds: { median: med(pick(r => r.measured.scroll.hydrateAdds)), values: pick(r => r.measured.scroll.hydrateAdds) }, hydrateDuring: pick(r => r.measured.scroll.hydrateAddsDuring), hydrateAfter: pick(r => r.measured.scroll.hydrateAddsAfter),
        codeHighlightedBefore: pick(r => r.measured.scroll.codeHighlightedBefore), codeHighlightedAfter: pick(r => r.measured.scroll.codeHighlightedAfter), katexBefore: pick(r => r.measured.scroll.katexBefore), katexAfter: pick(r => r.measured.scroll.katexAfter),
        windowMs: pick(r => r.measured.window.wallMs), lastDispatchAtMs: pick(r => r.pattern.lastDispatchAtMs), target: list.map(r => r.pattern.target),
        readerNodes: pick(r => r.observerInitial.readerNodes), scrollHeightBefore: pick(r => r.observerInitial.scrollHeight), scrollHeightAfter: pick(r => r.measured.scroll.scrollHeight),
        readerNodesAfter: pick(r => r.measured.after.readerNodes),
        phase: { during: pick(r => r.phaseSplit?.during), after: pick(r => r.phaseSplit?.after) }, hydrateAddsTimes: pick(r => r.measured.scroll.hydrateAddsTimes), hydrateAddsCount: pick(r => r.measured.scroll.hydrateAdds), telemetry: pick(r => r.telemetry),
        pageErrors: pick(r => r.pageErrors?.length ?? 0),
      }
    }
  }
  return scenarios
}

function fmtStat (s, digits = 1) { if (!s || s.median == null) return '—'; return String(round(s.median, digits)) }

function mdSummary (meta, scenarios) {
  const L = []
  L.push('# v2 benchmark — ' + meta.run + ' (' + meta.finishedAt + ')')
  L.push('')
  L.push('Plugin: lib/client.js ' + (meta.plugin.libBytes ?? '?') + ' B sha256 ' + (meta.plugin.libSha256 || '?').slice(0, 12) + ' · DSH Web :' + DSH_PORT + ' · Edge CDP :' + PAGE_PORT + ' · 1440x900 DPR 1 · reps=' + REPS + ' · settle=' + SETTLE_MS + 'ms')
  L.push('')
  L.push('## Open timings')
  L.push('')
  L.push('| Scenario | wall ms (median) | reader root | first blocks | headings 163 | first KaTeX | first code | settled | load event | layouts / layoutMs | scriptMs / styleMs | DOM nodes | long tasks (probe) | LoAF (probe) | errors |')
  L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const name of ['cold-open', 'soft-open']) {
    const a = scenarios[name]; if (!a || a.failed) { L.push('| ' + name + ' | failed | | | | | | | | | | | | | |'); continue }
    const lt = a.longtasksFromProbe.map(x => x.count + '/' + x.totalMs).join(', ')
    const lf = a.loafFromProbe.map(x => x.count + '/' + x.totalMs).join(', ')
    L.push('| ' + name + ' | ' + a.wallMs.median + ' [' + a.wallMs.values.join(', ') + '] | ' + (a.readerAtMs.median ?? '—') + ' | ' + (a.blocksAtMs.median ?? '—') + ' | ' + (a.headingsAtMs.median ?? '—') + ' | ' + (a.katexAtMs.median ?? '—') + ' | ' + (a.codeAtMs.median ?? '—') + ' | ' + (a.settledAtMs.median ?? '—') + ' | ' + (a.loadWallMs?.median ?? '—') + ' | ' + a.metrics.layouts + ' / ' + a.metrics.layoutMs + 'ms | ' + a.metrics.scriptMs + ' / ' + a.metrics.styleMs + 'ms | ' + a.metrics.nodes + ' | ' + lt + ' | ' + lf + ' | ' + a.pageErrors.join(',') + (a.fallbackReps ? ' (fallback ' + a.fallbackReps + ')' : '') + ' |')
  }
  L.push('')
  L.push('## Native wheel (5s patterns; identical event streams to archived benchmark)')
  L.push('')
  L.push('| Scenario | moved | rAF p50 | rAF p95 | rAF p99 (min-max) | rAF max | >50ms / >100ms | during-scroll p99 / max / >50 | LongTask count / total / max | LoAF count / total / blocking / max | script / layout / style / task ms | layouts (per rep) | styles | nodes | heap MB | code hl / katex after | hydrate adds | progress style/aria | outline active muts | errors |')
  L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const name of wanted) {
    const a = scenarios[name]; if (!a || a.failed || !a.rafP99) continue
    L.push('| ' + name + ' | ' + a.moved.join(',') + ' / ' + a.expectedMoved[0] + ' | ' + fmtStat(a.rafP50) + ' | ' + fmtStat(a.rafP95) + ' | ' + fmtStat(a.rafP99) + ' (' + a.rafP99Min + '–' + a.rafP99Max + ') | ' + fmtStat(a.rafMax) + ' | ' + a.rafOver50.median + ' / ' + a.rafOver100.median + ' | ' + fmtStat(a.rafDuringP99) + ' / ' + fmtStat(a.rafDuringMax) + ' / ' + a.rafDuringOver50.median + ' | ' + a.ltCount.median + ' / ' + round(a.ltTotalMs.median) + ' / ' + round(a.ltMaxMs.median) + ' | ' + a.loafCount.median + ' / ' + round(a.loafTotalMs.median) + ' / ' + round(a.loafBlockingMs.median) + ' / ' + round(a.loafMaxMs.median) + ' | ' + round(a.scriptMs.median) + ' / ' + round(a.layoutMs.median) + ' / ' + round(a.styleMs.median) + ' / ' + round(a.taskMs.median) + ' | ' + a.layouts.median + ' (' + a.layouts.values.join(',') + ') | ' + a.styles.median + ' | ' + a.nodesAfter.join(',') + ' | ' + a.heapMB.join(',') + ' | ' + a.codeHighlightedAfter.join(',') + ' / ' + a.katexAfter.join(',') + ' | ' + a.hydrateAdds.median + ' | ' + a.progressStyleMuts.median + ' / ' + a.progressAriaMuts.values.join(',') + ' | ' + a.outlineActiveMuts.join(',') + ' | ' + a.pageErrors.join(',') + ' |')
  }
  L.push('')
  L.push('')
  L.push('### Phase split: during scroll (before → last dispatch + 45 ms) vs post-stop (rest of settle window)')
  L.push('')
  L.push('| Scenario | during: layouts / layoutMs / styleMs | during: LT count / total / max ms | during: LoAF count / total / max | hydrate adds during | after: layouts / layoutMs / styleMs | after: LT count / total / max ms | after: LoAF count / total / max | hydrate adds after | initial → after scrollHeight | reader nodes (initial → after) | total DOM nodes after |')
  L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  const medOf = (arr) => { const v = arr.filter(x => Number.isFinite(x)).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null }
  for (const name of wanted) {
    const a = scenarios[name]; if (!a || a.failed || !a.phase) continue
    const d = a.phase.during; const f = a.phase.after
    L.push('| ' + name + ' | ' + medOf(d.map(x => x.layouts)) + ' / ' + medOf(d.map(x => x.layoutMs)) + ' / ' + medOf(d.map(x => x.styleMs)) + ' | ' + medOf(d.map(x => x.longtasks?.count)) + ' / ' + medOf(d.map(x => x.longtasks?.totalMs)) + ' / ' + medOf(d.map(x => x.longtasks?.maxMs)) + ' | ' + medOf(d.map(x => x.loaf?.count)) + ' / ' + medOf(d.map(x => x.loaf?.totalMs)) + ' / ' + medOf(d.map(x => x.loaf?.maxMs)) + ' | ' + medOf(d.map(x => x.hydrateAdds)) + ' | ' + medOf(f.map(x => x.layouts)) + ' / ' + medOf(f.map(x => x.layoutMs)) + ' / ' + medOf(f.map(x => x.styleMs)) + ' | ' + medOf(f.map(x => x.longtasks?.count)) + ' / ' + medOf(f.map(x => x.longtasks?.totalMs)) + ' / ' + medOf(f.map(x => x.longtasks?.maxMs)) + ' | ' + medOf(f.map(x => x.loaf?.count)) + ' / ' + medOf(f.map(x => x.loaf?.totalMs)) + ' / ' + medOf(f.map(x => x.loaf?.maxMs)) + ' | ' + medOf(f.map(x => x.hydrateAdds)) + ' | ' + a.scrollHeightBefore.join(',') + ' → ' + a.scrollHeightAfter.join(',') + ' | ' + a.readerNodes.join(',') + ' → ' + a.readerNodesAfter.join(',') + ' | ' + a.nodesAfter.join(',') + ' |')
  }
  L.push('')
  L.push('Per-rep briefs:')
  L.push('')
  for (const r of meta.runs) L.push('- ' + (r.brief || ('FAILED ' + r.scenario + ': ' + r.error)))
  return L.join('\n')
}

/* ───────────── main ───────────── */
async function main () {
  const conn = await connect()
  cdp = conn.cdp; pageErrors = conn.pageErrors
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + pageInitOpenProbe.toString() + ')()' }).catch(e => console.log('init probe install failed: ' + e.message))
  if (process.env.BENCH_DIAG_CSS) {
    const css = JSON.stringify(process.env.BENCH_DIAG_CSS)
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(() => { const put = () => { const s = document.createElement("style"); s.id = "bench-diag"; s.textContent = ' + css + '; (document.head || document.documentElement).appendChild(s) }; if (document.documentElement) put(); else document.addEventListener("DOMContentLoaded", put, { once: true }) })()' }).catch(e => console.log('init diag css install failed: ' + e.message))
  }
  if (process.env.BENCH_DIAG_NO_HYDRATE) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(() => { const Native = window.IntersectionObserver; if (!Native) return; window.IntersectionObserver = function (cb, opts) { const real = new Native(cb, opts); const noop = !!(opts && typeof opts.rootMargin === "string" && opts.rootMargin.indexOf("600px") === 0); return { observe (el) { if (!noop) real.observe(el) }, unobserve (el) { real.unobserve(el) }, disconnect () { real.disconnect() }, takeRecords () { return real.takeRecords() }, root: real.root, rootMargin: real.rootMargin, thresholds: real.thresholds } }; window.IntersectionObserver.prototype = Native.prototype })()' }).catch(e => console.log('init no-hydrate install failed: ' + e.message))
  }
  await sleepMs(1200)
  await dismissAndReady()
  await sleepMs(400)
  const meta = {
    run: 'v2', startedAt: new Date().toISOString(), node: process.version, platform: process.platform, arch: process.arch, pagePort: PAGE_PORT, dshPort: DSH_PORT, outDir: OUT, reps: REPS, settleMs: SETTLE_MS, scenarios: wanted, plugin: PLUGIN,
    wheelPatterns: Object.fromEntries(Object.entries(WHEEL_PATTERNS).map(([k, v]) => [k, { events: v.events.length, totalAbsPx: v.totalAbsPx, expectedEndPx: v.expectedEndPx, lastAtMs: v.events[v.events.length - 1].at }])),
    viewport: await cdp.evaluate('[innerWidth, innerHeight, devicePixelRatio]'),
  }
  console.log('META ' + JSON.stringify({ out: OUT, reps: REPS, plugin: PLUGIN, scenarios: wanted }))
  saveJson(OUT + '/meta.json', meta)
  const aggregateOnly = process.env.BENCH_AGGREGATE_ONLY === '1'
  if (aggregateOnly) {
    const runs = []
    for (const name of wanted) {
      for (let rep = 1; rep <= REPS; rep++) {
        const f = OUT + '/' + name + '-rep' + rep + '.json'
        if (existsSync(f)) runs.push(JSON.parse(readFileSync(f, 'utf8')))
        else runs.push({ scenario: name, rep, failed: true, error: 'missing rep file' })
      }
    }
    const finishedAt = new Date().toISOString()
    meta.finishedAt = finishedAt; meta.runs = runs.map(r => r.failed ? r : { scenario: r.scenario, rep: r.rep, brief: r.brief, pageErrors: r.pageErrors?.length ?? 0 })
    const scenarios = aggregate(runs)
    meta.scenarios = scenarios
    saveJson(OUT + '/summary.json', { meta, scenarios })
    writeFileSync(OUT + '/summary.md', mdSummary(meta, scenarios))
    console.log('AGGREGATED ' + runs.filter(r => !r.failed).length + ' runs -> ' + OUT)
    return
  }
  if (WARMUP) {
    try {
      console.log('warmup: reload + long-doc + quick traversal')
      await cdp.send('Page.reload', { ignoreCache: false })
      await sleepMs(3800)
      await dismissAndReady()
      await openLongDoc()
      await cdp.evaluate('(async () => { const sc = document.querySelector("[data-textpreview-body]"); for (let i = 0; i <= 24; i++) { sc.scrollTop = (sc.scrollHeight - sc.clientHeight) * i / 24; await new Promise(r => setTimeout(r, 45)) } sc.scrollTop = 0; await new Promise(r => setTimeout(r, 300)); return true })()')
      console.log('warmup done')
    } catch (e) { console.log('warmup failed (ignored): ' + (e.message || e)) }
  }
  const runs = []
  for (const scenarioName of wanted) {
    for (let rep = 1; rep <= REPS; rep++) {
      const started = Date.now()
      let run = null; let lastErr = null
      for (let attempt = 1; attempt <= 2 && !run; attempt++) {
        try {
          if (attempt > 1) { try { await cdp.send('Page.reload', { ignoreCache: false }) } catch {}; await sleepMs(3800); await dismissAndReady().catch(() => {}) }
          run = await runScenario(scenarioName, rep)
        } catch (e) { lastErr = e; console.log('ERROR ' + scenarioName + '#' + rep + ' attempt ' + attempt + ': ' + (e.stack || e.message || e)); await sleepMs(800) }
      }
      if (!run) { console.log('FAILED ' + scenarioName + '#' + rep + ': ' + (lastErr?.message || lastErr)); runs.push({ scenario: scenarioName, rep, failed: true, error: String(lastErr?.message || lastErr) }); continue }
      console.log('[' + new Date().toISOString().slice(11, 19) + '] (' + ((Date.now() - started) / 1000).toFixed(1) + 's) ' + run.brief)
      if (run.pageErrors?.length) console.log('  pageErrors(' + run.pageErrors.length + '): ' + JSON.stringify(run.pageErrors.slice(0, 3)))
      runs.push(run)
    }
  }
  const finishedAt = new Date().toISOString()
  meta.finishedAt = finishedAt; meta.runs = runs.map(r => r.failed ? r : { scenario: r.scenario, rep: r.rep, brief: r.brief, pageErrors: r.pageErrors?.length ?? 0 })
  const scenarios = aggregate(runs)
  meta.scenarios = scenarios
  saveJson(OUT + '/summary.json', { meta, scenarios })
  const md = mdSummary(meta, scenarios)
  writeFileSync(OUT + '/summary.md', md)
  console.log('\n' + md)
  console.log('DONE ' + OUT)
}

try { await main() } catch (e) { console.error('FATAL ' + (e.stack || e)); process.exitCode = 1 } finally { try { cdp?.close() } catch {} }
