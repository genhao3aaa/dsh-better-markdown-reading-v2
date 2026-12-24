/**
 * Shared helpers for the v2 benchmark + functional verification.
 * Real DSH Web UI (isolated bench/home on :59650) driven over CDP (headless Edge :9350).
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { CDP, listTargets, newPage, sleep } from './cdp.mjs'

export const BENCH_ROOT = 'D:/dsh_reading_v2/bench'
export const FIXTURES = BENCH_ROOT + '/fixtures'
export const PAGE_PORT = Number(process.env.BENCH_PAGE_PORT ?? 9350)
export const DSH_PORT = Number(process.env.BENCH_DSH_PORT ?? 59650)
export const DSH_URL = readFileSync(BENCH_ROOT + '/out/env/dsh-url.txt', 'utf8').trim()
export { sleep }
export const sleepMs = ms => sleep(ms)
export const sha256 = buf => createHash('sha256').update(buf).digest('hex')
export const round = (v, n = 2) => v == null || !Number.isFinite(Number(v)) ? v : Math.round(Number(v) * 10 ** n) / 10 ** n

/* ───────────── page-side functions (serialized with .toString()) ───────────── */

export function pageDismiss () {
  let n = 0
  const dlg = document.querySelector('[role=dialog]')
  if (dlg) {
    const b = [...dlg.querySelectorAll('button')].find(e => ['关闭', 'Close'].includes(e.getAttribute('aria-label') || '') || ['关闭', 'Close'].includes((e.innerText || '').trim()))
    if (b) { b.click(); n++ }
  }
  const more = [...document.querySelectorAll('button')].find(e => ['继续', 'Continue'].includes((e.innerText || '').trim()))
  if (more) { more.click(); n++ }
  return n
}

export function pageReaderState () {
  const readers = [...document.querySelectorAll('[data-v2-reader]')]
  const r = readers.find(e => e.getClientRects().length > 0) || readers[0] || null
  const visible = !!r && r.getClientRects().length > 0
  const scAll = [...document.querySelectorAll('[data-textpreview-body]')]
  const sc = (r && r.closest('[data-textpreview-body]')) || scAll.find(e => e.getClientRects().length > 0) || scAll[0] || null
  const blocksHost = r ? r.querySelector('.v2-blocks') : null
  const blocks = r ? [...r.querySelectorAll('.v2-block')] : []
  const qa = s => r ? [...r.querySelectorAll(s)] : []
  const q = s => r ? r.querySelectorAll(s).length : 0
  const hosts = [...document.querySelectorAll('[data-v2-theme-option]')]
  return {
    reader: !!r, visible,
    preview: document.querySelector('[data-document-preview]')?.getAttribute('data-document-preview') || null,
    url: r?.closest('[data-textpreview-url]')?.getAttribute('data-textpreview-url') || document.querySelector('[data-textpreview-url]:not([hidden])')?.getAttribute('data-textpreview-url') || '',
    title: r?.querySelector('.v2-title')?.innerText?.trim() || null,
    theme: r?.getAttribute('data-v2-theme') || null, font: r?.getAttribute('data-v2-font') || null,
    empty: r?.getAttribute('data-v2-empty') === 'true', streaming: r?.getAttribute('data-v2-streaming') === 'true',
    blocks: blocks.length,
    readerNodes: r ? r.getElementsByTagName('*').length : 0,
    headings: q('.v2-blocks h1, .v2-blocks h2, .v2-blocks h3, .v2-blocks h4, .v2-blocks h5, .v2-blocks h6'),
    h1: q('.v2-blocks h1'), h2: q('.v2-blocks h2'), h3: q('.v2-blocks h3'), h4: q('.v2-blocks h4'),
    katex: q('.katex'), katexDisplay: q('.katex-display'), katexErrors: q('.katex-error'),
    mathPlaceholders: q('.v2-math-inline, .v2-math-block'), mathPlain: qa('.v2-math-inline, .v2-math-block').filter(e => !e.querySelector('.katex')).length,
    codeBlocks: q('pre.v2-code'), codeHighlighted: q('pre.v2-code code.hljs, pre.v2-code .hljs'), copyButtons: q('.v2-copy'),
    tables: q('.v2-blocks table'), lists: q('.v2-blocks ul, .v2-blocks ol'), images: q('.v2-blocks img'),
    hydratedBlocks: blocks.filter(b => b.hasAttribute('data-v2-hydrated') || b.querySelector('.katex, .v2-copy, .hljs')).length,
    contentLen: blocksHost ? (blocksHost.innerText || '').length : 0,
    stats: r?.querySelector('.v2-stats')?.innerText?.replace(/\s+/g, ' ').trim() || null,
    heroText: r?.querySelector('.v2-hero')?.innerText?.replace(/\s+/g, ' ').trim().slice(0, 200) || null,
    footer: !!r?.querySelector('.v2-footer'), emptyEl: !!r?.querySelector('.v2-empty'),
    progress: { exists: !!document.querySelector('.v2-progress'), fill: !!document.querySelector('.v2-progress-fill'), valuenow: document.querySelector('.v2-progress')?.getAttribute('aria-valuenow') ?? null, transform: document.querySelector('.v2-progress-fill')?.style.transform ?? null },
    dock: [...document.querySelectorAll('.v2-dock-btn')].map(b => b.getAttribute('data-v2-action')),
    panels: [...document.querySelectorAll('[data-v2-panel]')].map(e => e.getAttribute('data-v2-panel')),
    outlineItems: document.querySelectorAll('.v2-outline-item').length,
    outlineActive: [...document.querySelectorAll('.v2-outline-item.is-active')].map(e => ({ id: e.getAttribute('data-v2-heading-id'), text: (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 70), ariaCurrent: e.getAttribute('aria-current') })),
    searchInput: document.querySelector('.v2-search-input')?.value ?? null,
    searchCount: document.querySelector('.v2-search-count')?.innerText?.replace(/\s+/g, ' ').trim() ?? null,
    searchHits: document.querySelectorAll('.v2-search-hit').length,
    activeEl: document.activeElement ? (document.activeElement.className || document.activeElement.tagName || '').toString().slice(0, 80) : null,
    toast: document.querySelector('.v2-toast')?.innerText?.replace(/\s+/g, ' ').trim() || null,
    flash: document.querySelectorAll('.v2-flash').length,
    rootVars: r ? { bg: r.style.getPropertyValue('--v2-bg'), fontSize: r.style.getPropertyValue('--v2-font-size'), width: r.style.getPropertyValue('--v2-content-width'), lineHeight: r.style.getPropertyValue('--v2-line-height'), font: r.style.getPropertyValue('--v2-font').slice(0, 40) } : null,
    hydratedAttr: r?.getAttribute('data-v2-hydrated-count') ?? null,
    telemetry: window.__V2_BENCH__ && typeof window.__V2_BENCH__.snapshot === 'function' ? (() => { try { return window.__V2_BENCH__.snapshot() } catch (e) { return null } })() : null,
    htmlVars: { bg: getComputedStyle(document.documentElement).getPropertyValue('--v2-bg').trim() },
    bodyBg: getComputedStyle(document.body).backgroundColor,
    domNodes: document.getElementsByTagName('*').length,
    scroller: sc ? { found: true, top: +sc.scrollTop.toFixed(1), height: sc.scrollHeight, client: sc.clientHeight, max: Math.max(0, sc.scrollHeight - sc.clientHeight) } : { found: false },
    tabs: [...document.querySelectorAll('[role=tab]')].map(e => (e.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean),
    inner: [innerWidth, innerHeight, devicePixelRatio],
    fonts: document.fonts?.status || 'n/a',
  }
}

export function pageResetScroll () {
  const sc = document.querySelector('[data-textpreview-body]')
  if (sc) sc.scrollTop = 0
  window.scrollTo(0, 0)
  return sc ? sc.scrollTop : null
}

/* ───────────── Node-side helpers ───────────── */

export async function connect ({ navigate = true } = {}) {
  let targets = (await listTargets(PAGE_PORT)).filter(t => t.type === 'page')
  let target = targets.find(t => t.url.includes(String(DSH_PORT)))
  if (!target) {
    target = await newPage(PAGE_PORT, 'about:blank')
    await sleep(500)
  }
  const cdp = await CDP.connect(target.webSocketDebuggerUrl)
  const pageErrors = []
  cdp.on('Runtime.exceptionThrown', e => { if (pageErrors.length < 80) pageErrors.push({ kind: 'exception', text: (e.exceptionDetails?.exception?.description ?? e.exceptionDetails?.text ?? '').slice(0, 500), at: new Date().toISOString() }) })
  cdp.on('Runtime.consoleAPICalled', e => { if ((e.type === 'error' || e.type === 'warning') && pageErrors.length < 80) pageErrors.push({ kind: 'console.' + e.type, text: (e.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 500), at: new Date().toISOString() }) })
  cdp.on('Log.entryAdded', e => { if (e.entry?.level === 'error' && pageErrors.length < 80) pageErrors.push({ kind: 'log.error', text: (e.entry.text ?? '').slice(0, 500), at: new Date().toISOString() }) })
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable'); await cdp.send('Performance.enable')
  try { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }) } catch {}
  if (navigate && !(target.url || '').includes(String(DSH_PORT))) {
    const load = cdp.once('Page.loadEventFired', 30000).catch(() => null)
    await cdp.send('Page.navigate', { url: DSH_URL }).catch(() => {})
    await load
    await sleep(2500)
  }
  return { cdp, pageErrors, target }
}

export async function evaluate (cdp, fn, ...args) {
  return cdp.evaluate('(' + fn.toString() + ')(' + args.map(a => JSON.stringify(a)).join(',') + ')')
}

export async function dismissOverlays (cdp) {
  for (let i = 0; i < 6; i++) {
    let n = 0
    try { n = await cdp.evaluate('(' + pageDismiss.toString() + ')()') } catch { n = 0 }
    if (!n) break
    await sleep(300)
  }
  await sleep(120)
}

const FILE_QUERY = (names) => `(() => { const names = ${JSON.stringify(names)}; return names.some(n => [...document.querySelectorAll('button')].some(e => (e.innerText || '').trim() === n)) })()`
const ALL_FILES = ['long-doc.md', 'long-annotated.md', 'small-doc.md', 'stream-doc.md', 'stream-seed.md', 'empty.md', 'manifest.json']

export async function ensureWorkspaceFiles (cdp, names = ALL_FILES) {
  const query = FILE_QUERY(names)
  for (let attempt = 0; attempt < 5; attempt++) {
    if (await cdp.evaluate(query).catch(() => false)) return true
    // open right sidebar if closed
    await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(e => (e.getAttribute('aria-label') || '').includes('打开右侧边栏')); if (b) { b.click(); return true } return false })()`).catch(() => {})
    await sleep(600)
    if (await cdp.evaluate(query).catch(() => false)) return true
    // activate the workspace files tab / button
    await cdp.evaluate(`(() => { const t = [...document.querySelectorAll('[role=tab]')].find(e => ['文件', 'Files'].includes((e.innerText || '').trim())); if (t) { t.click(); return true } const b = [...document.querySelectorAll('button')].find(e => (e.innerText || '').includes('工作区文件')); if (b) { b.click(); return true } return false })()`).catch(() => {})
    await sleep(900)
    if (await cdp.evaluate(query).catch(() => false)) return true
  }
  return false
}

export async function state (cdp) {
  return cdp.evaluate('(' + pageReaderState.toString() + ')()')
}

export function docMatches (st, fileName) {
  const needle = String(fileName || '').toLowerCase()
  return (String(st.url || '') + ' ' + String(st.title || '')).toLowerCase().includes(needle)
}

export async function waitReaderStable (cdp, fileName, { expectHeadings = 1, timeoutMs = 30000, stableMs = 320, minBlocks = 1, requireContent = true } = {}) {
  const started = Date.now()
  let last = null; let lastKey = null; let keySince = 0; let keyCount = 0
  while (Date.now() - started < timeoutMs) {
    let st
    try { st = await state(cdp) } catch { await sleep(120); continue }
    last = st
    const ok = st.reader && docMatches(st, fileName) && st.blocks >= minBlocks && st.headings >= expectHeadings && (!requireContent || st.contentLen > 30) && st.fonts !== 'loading'
    if (ok) {
      const key = [st.blocks, st.headings, st.katex, st.codeHighlighted, st.copyButtons, st.scroller.height, st.contentLen].join('|')
      const now = Date.now()
      if (key !== lastKey) { lastKey = key; keySince = now; keyCount = 1 } else { keyCount += 1 }
      if (keyCount >= 2 && now - keySince >= stableMs) {
        try {
          await cdp.evaluate('Promise.race([document.fonts.ready.then(() => true), new Promise(r => setTimeout(() => r(false), 1500))])')
          await cdp.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')
        } catch {}
        await sleep(60)
        const final = await state(cdp)
        return { ...final, waitMs: Date.now() - started }
      }
    } else { lastKey = null; keyCount = 0 }
    await sleep(70)
  }
  throw new Error('waitReaderStable timeout for ' + fileName + ': ' + JSON.stringify(last))
}

export async function closeDocTab (cdp, fileName) {
  return cdp.evaluate(`(() => {
    const t = [...document.querySelectorAll('[role=tab]')].find(e => (e.innerText || '').replace(/\\s+/g, ' ').trim() === ${JSON.stringify(fileName)});
    if (!t) return false;
    const b = t.querySelector('button[aria-label="关闭"], button[aria-label="Close"]') || [...t.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') || '').includes('关闭'));
    if (b) { b.click(); return true }
    return false
  })()`)
}

export async function openDoc (cdp, fileName, opts = {}) {
  const started = Date.now()
  try {
    const tabClicked = await cdp.evaluate(`(() => { const t = [...document.querySelectorAll('[role=tab]')].find(e => (e.innerText || '').replace(/\\s+/g, ' ').trim() === ${JSON.stringify(fileName)}); if (t) { t.click(); return true } return false })()`)
    if (tabClicked) await sleep(220)
    else {
      const ready = await ensureWorkspaceFiles(cdp, [fileName])
      if (!ready) throw new Error('workspace files pane did not show ' + fileName)
      const clicked = await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(e => (e.innerText || '').trim() === ${JSON.stringify(fileName)}); if (b) { b.click(); return true } return false })()`)
      if (!clicked) throw new Error('file button not found: ' + fileName)
      await sleep(220)
    }
  } catch (e) { throw e }
  const st = await waitReaderStable(cdp, fileName, opts)
  return { ...st, openMs: Date.now() - started }
}

export async function reloadPage (cdp, { waitMs = 0 } = {}) {
  const load = cdp.once('Page.loadEventFired', 30000).catch(() => null)
  await cdp.send('Page.reload', { ignoreCache: false })
  const tLoad = Date.now()
  await load
  if (waitMs) await sleep(waitMs)
  return { loadMs: Date.now() - tLoad }
}

export async function metricsSnapshot (cdp) {
  const r = await cdp.send('Performance.getMetrics')
  const m = Object.fromEntries(r.metrics.map(x => [x.name, x.value]))
  return m
}

export const METRIC_KEYS = ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration', 'TaskOtherDuration', 'V8CompileDuration', 'LayoutCount', 'RecalcStyleCount', 'JSEventListeners', 'Nodes', 'JSHeapUsedSize', 'Documents', 'Frames']
export function pickMetrics (m) {
  const o = {}
  for (const k of METRIC_KEYS) o[k] = m?.[k] ?? null
  if (m) {
    o.scriptMs = round((m.ScriptDuration ?? 0) * 1000)
    o.layoutMs = round((m.LayoutDuration ?? 0) * 1000)
    o.styleMs = round((m.RecalcStyleDuration ?? 0) * 1000)
    o.taskMs = round((m.TaskDuration ?? 0) * 1000)
    o.taskOtherMs = round((m.TaskOtherDuration ?? 0) * 1000)
    o.v8CompileMs = round((m.V8CompileDuration ?? 0) * 1000)
    o.heapMB = round((m.JSHeapUsedSize ?? 0) / 1048576, 2)
    o.layouts = m.LayoutCount ?? null; o.styles = m.RecalcStyleCount ?? null; o.nodes = m.Nodes ?? null
  }
  return o
}
export function deltaMetrics (before, after) {
  const d = k => (after?.[k] ?? 0) - (before?.[k] ?? 0)
  return {
    scriptMs: round(d('ScriptDuration') * 1000), layoutMs: round(d('LayoutDuration') * 1000), styleMs: round(d('RecalcStyleDuration') * 1000), taskMs: round(d('TaskDuration') * 1000), taskOtherMs: round(d('TaskOtherDuration') * 1000), v8CompileMs: round(d('V8CompileDuration') * 1000),
    layouts: d('LayoutCount'), styles: d('RecalcStyleCount'), nodesDelta: d('Nodes'), listenersDelta: d('JSEventListeners'), heapDeltaKB: Math.round(d('JSHeapUsedSize') / 1024),
  }
}

export function saveJson (file, data) {
  writeFileSync(file, JSON.stringify(data, null, 1))
}

export function stat (arr) {
  const v = arr.filter(x => Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return { n: 0, p50: null, p95: null, p99: null, max: null, mean: null, over50: 0, over100: 0 }
  const q = p => v[Math.min(v.length - 1, Math.floor(v.length * p))]
  return { n: v.length, p50: round(q(0.5)), p95: round(q(0.95)), p99: round(q(0.99)), max: round(v[v.length - 1]), mean: round(v.reduce((a, b) => a + b, 0) / v.length), over50: v.filter(x => x > 50).length, over100: v.filter(x => x > 100).length, over16: v.filter(x => x > 16).length }
}

