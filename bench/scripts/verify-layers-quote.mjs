#!/usr/bin/env node
/**
 * verify-layers-quote.mjs — regression for Better Markdown Reading v2:
 *   sidebar collapse/expand chrome visibility + alignment,
 *   host settings-modal layering + keyboard ownership,
 *   real-mouse selection quote pill -> native host quote insertion/undo,
 *   quote ownership negative cases (search input / panel / code Copy),
 *   multi-paragraph quote text (paragraph breaks preserved),
 *   split-pane pill ownership (each pane's pill quotes its own text into the
 *   same composer), and no new page errors during the run.
 *
 * Environment: isolated DSH Web (bench/out/env/dsh-url.txt, default :59650) +
 * headless Edge CDP (default :9350). Never talks to the live 63800 session.
 *
 * Usage:
 *   node bench/scripts/verify-layers-quote.mjs [options]
 *
 * Options:
 *   --tag=<name>    evidence directory = bench/out/layers-quote-<name> (default "latest")
 *   --no-restore    do not restore layout / draft / reload at the end
 *   --no-reload     do not reload the page at the start (use current page as-is)
 *   --help, -h      this text
 *
 * Exit code: 0 = PASS (all error-severity checks pass, no fatal page errors),
 *            1 = FAIL. Warnings never fail the run but are printed and stored.
 */
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listTargets, CDP, sleep } from './cdp.mjs'

const BENCH_ROOT = 'D:/dsh_reading_v2/bench'
const REPO_ROOT = 'D:/dsh_reading_v2'
const PAGE_PORT = Number(process.env.BENCH_PAGE_PORT ?? 9350)
const DSH_PORT = Number(process.env.BENCH_DSH_PORT ?? 59650)
const SCRIPT_VERSION = '1.0.0'

const TOL = 1.05
const PREFIX = '请解释这段话：'
const WORKSPACE = 'v2-bench-fixtures'
const QUOTE_LABEL = '引用文本'
const QUOTE_TITLE = '引用到对话框'
const QUOTE_FAILED = '当前无法插入引用，请确认对话框可编辑'
const FIRST_SENTENCE = 'The operator guide recommends tracking compaction window, linearization point, and visibility watermark on the same dashboard so that consensus anomalies are visible early.'
const SENTENCE2 = 'A consensus implementation should treat compaction window as a safety property and linearization point as a liveness property.'
const SECOND_PARAGRAPH_SENTENCE = 'The consensus group periodically verifies that term fencing still holds after compaction and membership changes.'
const DUAL_LEFT_DOC = 'long-doc.md'
const DUAL_RIGHT_DOC = 'long-annotated.md'
const PRIMARY_DOC = 'long-doc.md'
const PRIMARY_TITLE = 'long-doc'
const SECOND_TITLE = 'long-annotated'
const ENV_NETWORK_RE = /ERR_NETWORK_IO_SUSPENDED|ERR_CONNECTION_(?:CLOSED|RESET|REFUSED|ABORTED|TIMED_OUT)|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|connection lost/i

const STEP_LABELS = [
  'setup', 'collapse-expand', 'settings-layer-keyboard', 'quote-flow', 'quote-negatives',
  'quote-multi-paragraph', 'quote-failure-toast', 'resize-optional', 'dual-pane', 'cleanup',
]

/* ─────────────────────────────── args / help ─────────────────────────────── */

function parseArgs(argv) {
  const opts = { tag: 'latest', restore: true, reload: true, help: false, badOption: null }
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]
    const eq = raw.indexOf('=')
    const name = eq >= 0 ? raw.slice(0, eq) : raw
    const val = eq >= 0 ? raw.slice(eq + 1) : null
    const take = () => {
      if (val !== null) return val
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) return argv[++i]
      return ''
    }
    if (name === '--help' || name === '-h') opts.help = true
    else if (name === '--tag') { opts.tag = take(); if (!opts.tag) opts.badOption = '--tag needs a value' }
    else if (name === '--no-restore') opts.restore = false
    else if (name === '--restore') opts.restore = true
    else if (name === '--no-reload') opts.reload = false
    else if (name === '--reload') opts.reload = true
    else { opts.badOption = raw; opts.help = true }
  }
  if (opts.tag && !/^[A-Za-z0-9._-]+$/.test(opts.tag)) { opts.badOption = `invalid --tag: ${opts.tag}`; opts.help = true }
  return opts
}

const HELP = `verify-layers-quote.mjs — layers / sidebar chrome / quote-pill regression for BMR v2

Usage: node bench/scripts/verify-layers-quote.mjs [options]

  --tag=<name>   evidence dir bench/out/layers-quote-<name> (default: latest)
  --no-restore   skip the final cleanup/reload/restore
  --no-reload    use the current page without an initial reload
  --help, -h     this text

Requires isolated DSH Web (bench/out/env/dsh-url.txt, port ${DSH_PORT}) and headless Edge CDP
(port ${PAGE_PORT}). Never touches the live DSH. All product interactions use real CDP mouse/key
events; only test instrumentation (setDraft, programmatic selections, simulated insertQuote
refusal) touches page internals and is logged in report.json.
`

/* ─────────────────────────────── run state / checks ─────────────────────────────── */

const RUN = {
  checks: [],
  interactions: [],
  instrumentation: [],
  waits: [],
  screenshots: [],
  events: [],
  notes: [],
}
let OUT_DIR = join(BENCH_ROOT, 'out', 'layers-quote-latest')
let START_MS = 0
let cdp = null
let pageErrors = []
const stage = { current: 'init' }

const round = (v, n = 2) => (v == null || !Number.isFinite(Number(v)) ? v : Math.round(Number(v) * 10 ** n) / 10 ** n)
const norm = t => String(t == null ? '' : t).replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim()
const compact = (v, max = 420) => {
  let s
  try { s = typeof v === 'string' ? v : JSON.stringify(v) } catch { s = String(v) }
  if (s == null) s = String(v)
  return s.length > max ? s.slice(0, max) + `…(+${s.length - max})` : s
}
const event = (label, extra) => {
  RUN.events.push({ label, stage: stage.current, atMs: Date.now() - START_MS, ...(extra || {}) })
}
const instrument = (kind, detail) => {
  RUN.instrumentation.push({ kind, stage: stage.current, atMs: Date.now() - START_MS, ...(detail || {}) })
}
const addCheck = (id, group, ok, expected, actual, severity = 'error', note = null) => {
  if (severity !== 'error' && severity !== 'warn') {
    // A note passed as the 6th positional argument: treat it as a note, not a severity.
    note = severity
    severity = 'error'
  }
  const entry = { id, group, severity, ok: !!ok, expected, actual }
  if (note) entry.note = note
  RUN.checks.push(entry)
  const tag = entry.ok ? 'PASS' : (severity === 'warn' ? 'WARN' : 'FAIL')
  console.log(`  ${tag} [${group}] ${id}`)
  return entry
}
const addWarn = (id, group, ok, expected, actual, note = null) => addCheck(id, group, ok, expected, actual, 'warn', note)

/* ─────────────────────────────── CDP plumbing ─────────────────────────────── */

async function ev(expression, { awaitPromise = true, returnByValue = true } = {}) {
  return cdp.evaluate(expression, { awaitPromise, returnByValue })
}
async function evalPage(fn, ...args) {
  return cdp.evaluate('(' + fn.toString() + ')(' + args.map(a => JSON.stringify(a)).join(',') + ')')
}
async function snapshot() { return evalPage(pageSnapshot) }
async function shot(name) {
  const png = await cdp.screenshot()
  writeFileSync(join(OUT_DIR, name), png)
  RUN.screenshots.push(name)
  return name
}
async function waitFor(fn, args = [], { timeoutMs = 8000, intervalMs = 140, label = 'wait' } = {}) {
  const started = Date.now()
  let last = null
  let lastErr = null
  while (Date.now() - started < timeoutMs) {
    try {
      last = await evalPage(fn, ...args)
      if (last) {
        RUN.waits.push({ label, ok: true, waitedMs: Date.now() - started })
        return { ok: true, value: last, waitedMs: Date.now() - started }
      }
    } catch (error) { lastErr = String(error?.message || error) }
    await sleep(intervalMs)
  }
  RUN.waits.push({ label, ok: false, waitedMs: Date.now() - started, error: lastErr || undefined })
  return { ok: false, value: last, waitedMs: Date.now() - started }
}

async function connect() {
  const targets = (await listTargets(PAGE_PORT)).filter(t => t.type === 'page')
  const target = targets.find(t => String(t.url || '').includes(':' + DSH_PORT)) || targets.find(t => /^http:\/\/127\.0\.0\.1:/.test(String(t.url || '')))
  if (!target) throw new Error(`no DSH page target on CDP :${PAGE_PORT} (targets: ${targets.map(t => t.url).join(', ')})`)
  const conn = await CDP.connect(target.webSocketDebuggerUrl)
  await conn.send('Page.enable')
  await conn.send('Runtime.enable')
  await conn.send('Log.enable')
  const errors = []
  const push = entry => { if (errors.length < 300) errors.push({ ...entry, at: new Date().toISOString(), atMs: Date.now() }) }
  conn.on('Runtime.exceptionThrown', e => push({ kind: 'exception', text: String(e.exceptionDetails?.exception?.description ?? e.exceptionDetails?.text ?? '').slice(0, 900) }))
  conn.on('Runtime.consoleAPICalled', e => { if (e.type === 'error' || e.type === 'warning') push({ kind: 'console.' + e.type, text: (e.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 700) }) })
  conn.on('Log.entryAdded', e => { if (e.entry?.level === 'error' || e.entry?.level === 'warning') push({ kind: 'log.' + e.entry.level, text: String(e.entry.text ?? '').slice(0, 700) }) })
  return { cdp: conn, errors, target }
}

async function reloadPage() {
  const load = cdp.once('Page.loadEventFired', 30000).catch(() => null)
  await cdp.send('Page.reload', { ignoreCache: false })
  await load
  await sleep(650)
}

/* ─────────────────────────────── mouse / keyboard ─────────────────────────────── */

async function clickAt(x, y, label = 'click', { waitMs = 0 } = {}) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await sleep(20)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
  RUN.interactions.push({ kind: 'click', label, at: [round(x), round(y)], mode: 'cdp-mouse', stage: stage.current, atMs: Date.now() - START_MS })
  if (waitMs) await sleep(waitMs)
}

async function dragReal(x1, y1, x2, y2, { steps = 14, holdAtEnd = false, label = 'drag' } = {}) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 })
  await sleep(35)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 })
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, button: 'left', buttons: 1 })
    await sleep(16)
  }
  RUN.interactions.push({ kind: 'drag', label, from: [round(x1), round(y1)], to: [round(x2), round(y2)], steps, holdAtEnd, mode: 'cdp-mouse', stage: stage.current, atMs: Date.now() - START_MS })
  if (!holdAtEnd) await releaseDrag(x2, y2, label + '-release')
}

async function releaseDrag(x, y, label = 'drag-release') {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
  RUN.interactions.push({ kind: 'drag-release', label, at: [round(x), round(y)], mode: 'cdp-mouse', stage: stage.current, atMs: Date.now() - START_MS })
}

async function wheelAt(x, y, deltaY, label = 'wheel') {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, button: 'none', buttons: 0 })
  RUN.interactions.push({ kind: 'wheel', label, at: [round(x), round(y)], deltaY, mode: 'cdp-mouse', stage: stage.current, atMs: Date.now() - START_MS })
}

async function pressKey({ key, code, vk, modifiers = 0, label }) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
  RUN.interactions.push({ kind: 'key', label: label || key, key, modifiers, mode: 'cdp-key', stage: stage.current, atMs: Date.now() - START_MS })
}
const pressCtrlF = async (label = 'ctrl-f') => { await pressKey({ key: 'f', code: 'KeyF', vk: 70, modifiers: 2, label }); await sleep(330) }
const pressSlash = async (label = 'slash') => { await pressKey({ key: '/', code: 'Slash', vk: 191, modifiers: 0, label }); await sleep(330) }
const pressEscape = async (label = 'escape') => { await pressKey({ key: 'Escape', code: 'Escape', vk: 27, modifiers: 0, label }); await sleep(330) }
const pressCtrlZ = async (label = 'ctrl-z') => { await pressKey({ key: 'z', code: 'KeyZ', vk: 90, modifiers: 2, label }); await sleep(220) }
const pressCtrlA = async (label = 'ctrl-a') => { await pressKey({ key: 'a', code: 'KeyA', vk: 65, modifiers: 2, label }); await sleep(120) }
const pressBackspace = async (label = 'backspace') => { await pressKey({ key: 'Backspace', code: 'Backspace', vk: 8, modifiers: 0, label }); await sleep(160) }

async function typeText(text, label = 'insertText') {
  await cdp.send('Input.insertText', { text })
  RUN.interactions.push({ kind: 'insertText', label, text, mode: 'cdp-input', stage: stage.current, atMs: Date.now() - START_MS })
  await sleep(260)
}

async function installKeyLog() {
  await ev(`(() => {
    window.__lqKeyLog = []
    if (!window.__lqKeyLoggerInstalled) {
      window.__lqKeyLoggerInstalled = true
      window.addEventListener('keydown', e => {
        try { (window.__lqKeyLog = window.__lqKeyLog || []).push({ key: e.key, ctrl: !!(e.ctrlKey || e.metaKey), alt: !!e.altKey, shift: !!e.shiftKey, def: e.defaultPrevented, target: e.target ? (e.target.tagName + '.' + String(e.target.className || '').slice(0, 55)) : null, at: Date.now() }) } catch (_) {}
      }, false)
    }
    return true
  })()`)
}
const resetKeyLog = async () => { await ev(`(window.__lqKeyLog = [], true)`).catch(() => {}) }
const readKeyLog = async () => ev(`(window.__lqKeyLog || []).slice()`).catch(() => [])

/* ─────────────────────────────── page-side functions ─────────────────────────────── */

function pageAppReady() {
  const surface = !!document.querySelector('[data-dockkit-surface]')
  const composer = !!document.querySelector('[data-composer-input]')
  const controls = [...document.querySelectorAll('button')].some(b => {
    const r = b.getBoundingClientRect()
    return r.width > 0 && /打开右侧边栏|收起右侧边栏|全屏|退出全屏/.test(b.getAttribute('aria-label') || '')
  })
  return surface || (composer && controls)
}

function pageFindDialog() {
  const strictShown = el => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    if (!(r.width > 0 && r.height > 0)) return false
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.01) return false
    let p = el
    while (p && p.nodeType === 1) {
      if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') return false
      p = p.parentElement
    }
    return true
  }
  const dialogs = [...document.querySelectorAll('[role=dialog]')].filter(strictShown)
  if (!dialogs.length) return { found: false }
  const d = dialogs[0]
  const b = d.querySelector('button[aria-label="关闭"], button[aria-label="Close"]') || [...d.querySelectorAll('button')].find(x => /^(关闭|Close)$/.test((x.innerText || '').trim()))
  let close = null
  if (b && strictShown(b)) { const r = b.getBoundingClientRect(); close = { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
  const r = d.getBoundingClientRect()
  return { found: true, text: (d.innerText || '').replace(/\s+/g, ' ').trim(), modal: d.getAttribute('aria-modal'), close, box: { left: r.left, top: r.top, width: r.width, height: r.height } }
}

function pageSnapshot() {
  const r2 = v => Math.round(v * 100) / 100
  const vw = window.innerWidth || document.documentElement.clientWidth || 0
  const vh = window.innerHeight || document.documentElement.clientHeight || 0
  const rectOf = el => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: r2(r.left), top: r2(r.top), right: r2(r.right), bottom: r2(r.bottom), width: r2(r.width), height: r2(r.height) }
  }
  const strictShown = el => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    if (!(r.width > 0 && r.height > 0)) return false
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || Number(cs.opacity) < 0.01) return false
    let p = el
    while (p && p.nodeType === 1) {
      if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') return false
      p = p.parentElement
    }
    return true
  }
  const onScreen = el => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh
  }
  const hostOverlayOf = el => {
    let p = el
    while (p && p.nodeType === 1 && p !== document.body) {
      const cs = getComputedStyle(p)
      const z = parseInt(cs.zIndex, 10)
      if (cs.position === 'fixed' && Number.isFinite(z) && z >= 100) {
        return { tag: p.tagName, cls: String(p.className || '').slice(0, 100), z: cs.zIndex }
      }
      if (p.matches && p.matches('[role=dialog]')) {
        const o = p.closest('[class*="_overlay"]') || p.parentElement
        if (o) {
          const cs2 = getComputedStyle(o)
          const z2 = parseInt(cs2.zIndex, 10)
          if (Number.isFinite(z2) && z2 >= 100) return { tag: o.tagName, cls: String(o.className || '').slice(0, 100), z: cs2.zIndex }
        }
      }
      p = p.parentElement
    }
    return null
  }
  const describeHit = (x, y) => {
    const base = { x: r2(x), y: r2(y), tag: null, cls: null, id: null, inDock: false, dockInst: null, dockTitle: null, inPill: false, pillInst: null, inProgress: false, inPanel: false, panelType: null, inReader: false, readerInst: null, inComposer: false, inDialog: false, dialogText: null, hostOverlay: null, inOverlay: false }
    if (!(x >= 0 && y >= 0 && x < vw && y < vh)) return { ...base, offscreen: true }
    const h = document.elementFromPoint(x, y)
    if (!h) return { ...base, hitNone: true }
    const dock = h.closest('.v2-dock')
    const pill = h.closest('.v2-quote-action')
    const prog = h.closest('.v2-progress')
    const panel = h.closest('[data-v2-panel]')
    const reader = h.closest('[data-v2-reader]')
    const dialog = h.closest('[role=dialog]')
    const hostOverlay = hostOverlayOf(h)
    return {
      ...base,
      tag: h.tagName, cls: String(h.className || '').slice(0, 100), id: h.id || null,
      inDock: !!dock, dockInst: dock ? dock.getAttribute('data-v2-instance') : null, dockTitle: dock ? ((dock.querySelector('.v2-toolbar-title')?.innerText) || '').trim() : null,
      inPill: !!pill, pillInst: pill ? pill.getAttribute('data-v2-instance') : null,
      inProgress: !!prog, inPanel: !!panel, panelType: panel ? panel.getAttribute('data-v2-panel') : null,
      inReader: !!reader, readerInst: reader ? reader.getAttribute('data-v2-instance') : null,
      inComposer: !!h.closest('[data-composer-input]'),
      inDialog: !!dialog, dialogText: dialog ? ((dialog.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 70)) : null,
      hostOverlay, inOverlay: !!hostOverlay || !!h.closest('[class*="_overlay"]'),
    }
  }

  const readers = [...document.querySelectorAll('[data-v2-reader]')].map(r => {
    const sc = r.closest('[data-textpreview-body]') || r
    const pane = r.closest('[data-dockkit-pane]')
    const sb = rectOf(sc)
    const shown = strictShown(r)
    return {
      title: ((r.querySelector('.v2-title')?.innerText) || '').trim(),
      instance: r.getAttribute('data-v2-instance'),
      paneId: pane ? pane.getAttribute('data-dockkit-pane') : null,
      shown,
      visible: shown && onScreen(sc),
      scrollerBox: sb,
      scrollTop: Math.round(sc.scrollTop || 0),
      scrollHeight: sc.scrollHeight || 0,
      clientHeight: sc.clientHeight || 0,
      blocks: r.querySelectorAll('.v2-block').length,
      theme: r.getAttribute('data-v2-theme') || null,
    }
  })

  const dockEls = [...document.querySelectorAll('.v2-dock')]
  const docks = dockEls.map(d => {
    const b = rectOf(d)
    const visible = strictShown(d) && onScreen(d)
    const inst = d.getAttribute('data-v2-instance')
    const rd = readers.find(r => r.instance === inst)
    const scb = rd ? rd.scrollerBox : null
    const center = b && b.width > 0 ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null
    const top = b && scb && b.height > 0 ? { x: scb.left + scb.width / 2, y: b.top + Math.min(23, b.height / 2) } : null
    const cs = getComputedStyle(d)
    return {
      title: ((d.querySelector('.v2-toolbar-title')?.innerText) || '').trim(),
      instance: inst, visible, shown: strictShown(d), box: b,
      z: cs.zIndex, position: cs.position, ariaLabel: d.getAttribute('aria-label') || null,
      center, hitCenter: center ? describeHit(center.x, center.y) : null,
      hitAtTop: top ? describeHit(top.x, top.y) : null,
    }
  })

  const progress = [...document.querySelectorAll('.v2-progress')].map(p => {
    const b = rectOf(p)
    return {
      instance: p.getAttribute('data-v2-instance'), visible: strictShown(p) && onScreen(p), shown: strictShown(p), box: b,
      z: getComputedStyle(p).zIndex, ariaValueNow: p.getAttribute('aria-valuenow'),
    }
  })

  const panels = [...document.querySelectorAll('[data-v2-panel]')].map(p => {
    const input = p.querySelector('.v2-search-input') || p.querySelector('input')
    return {
      type: p.getAttribute('data-v2-panel'), instance: p.getAttribute('data-v2-instance'),
      visible: strictShown(p) && onScreen(p), shown: strictShown(p), box: rectOf(p),
      title: ((p.querySelector('.v2-panel-title')?.innerText) || '').replace(/\s+/g, ' ').trim(),
      hasSearchInput: !!p.querySelector('.v2-search-input'),
      searchInput: input ? {
        tag: input.tagName, value: input.value, selectionStart: input.selectionStart, selectionEnd: input.selectionEnd,
        selectedText: String(input.value || '').slice(input.selectionStart, input.selectionEnd),
        active: document.activeElement === input, box: rectOf(input),
      } : null,
    }
  })

  const pills = [...document.querySelectorAll('.v2-quote-action')].map(p => {
    const b = rectOf(p)
    const center = b ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null
    const hit = center ? describeHit(center.x, center.y) : null
    const cs = getComputedStyle(p)
    const shown = strictShown(p)
    return {
      instance: p.getAttribute('data-v2-instance'),
      text: (p.innerText || '').trim(), aria: p.getAttribute('aria-label'), title: p.getAttribute('title'),
      tag: p.tagName, type: p.getAttribute('type'), theme: p.getAttribute('data-v2-theme'),
      shown, visible: shown && onScreen(p), box: b,
      z: cs.zIndex, position: cs.position, backgroundColor: cs.backgroundColor, color: cs.color,
      borderRadius: cs.borderRadius, fontSize: cs.fontSize, hasIcon: !!p.querySelector('svg'),
      center, hit, hitInside: !!(hit && hit.inPill),
    }
  })

  const toasts = [...document.querySelectorAll('.v2-toast')].map(t => ({
    text: (t.innerText || '').replace(/\s+/g, ' ').trim(), instance: t.getAttribute('data-v2-instance'),
    visible: strictShown(t) && onScreen(t), box: rectOf(t), z: getComputedStyle(t).zIndex,
  }))

  const ce = document.querySelector('[data-composer-input]')
  const composer = ce ? {
    exists: true,
    editable: ce.getAttribute('contenteditable') === 'true',
    role: ce.getAttribute('role'),
    box: rectOf(ce),
    text: ce.innerText || '',
    normalized: (ce.innerText || '').replace(/\s+/g, ' ').trim(),
    quotes: [...ce.querySelectorAll('[data-composer-quote]')].map(q => ({ innerText: (q.innerText || '').replace(/\s+/g, ' ').trim(), textContent: q.textContent || '' })),
    previews: [...ce.querySelectorAll('[data-quote-preview-text]')].map(p => ({ innerText: (p.innerText || '').replace(/\s+/g, ' ').trim(), textContent: p.textContent || '' })),
    activeInComposer: !!(document.activeElement && (document.activeElement === ce || ce.contains(document.activeElement))),
    activeIsComposer: document.activeElement === ce,
  } : { exists: false, editable: false, quotes: [], previews: [], activeInComposer: false }

  const overlays = [...document.querySelectorAll('body *')].filter(el => {
    const cs = getComputedStyle(el)
    if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.01) return false
    const z = parseInt(cs.zIndex, 10)
    if (!Number.isFinite(z) || z < 100) return false
    const r = el.getBoundingClientRect()
    return r.width >= vw * 0.9 && r.height >= vh * 0.9 && r.left <= 1 && r.top <= 1
  }).map(el => {
    const cs = getComputedStyle(el)
    const dlg = el.querySelector('[role=dialog]')
    const masks = [...el.querySelectorAll('*')].filter(c => {
      const cr = c.getBoundingClientRect()
      const ccs = getComputedStyle(c)
      return cr.width >= vw * 0.85 && cr.height >= vh * 0.85 && ccs.backgroundColor !== 'rgba(0, 0, 0, 0)' && ccs.backgroundColor !== 'transparent'
    }).map(c => ({ tag: c.tagName, cls: String(c.className || '').slice(0, 90), bg: getComputedStyle(c).backgroundColor }))
    return {
      tag: el.tagName, cls: String(el.className || '').slice(0, 100), z: cs.zIndex, zNum: parseInt(cs.zIndex, 10), position: cs.position, bg: cs.backgroundColor,
      box: rectOf(el), hasDialog: !!dlg, dialogModal: dlg ? dlg.getAttribute('aria-modal') : null, masks,
    }
  })

  const dialogs = [...document.querySelectorAll('[role=dialog]')].filter(strictShown).map(d => ({
    cls: String(d.className || '').slice(0, 90), role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'),
    text: (d.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 220), box: rectOf(d),
  }))

  const menus = [...document.querySelectorAll('[role=menu]')].filter(strictShown).map(m => ({
    box: rectOf(m),
    items: [...m.querySelectorAll('[role=menuitem]')].filter(strictShown).map(i => {
      const r = i.getBoundingClientRect()
      return { text: (i.innerText || '').replace(/\s+/g, ' ').trim(), x: r.left + r.width / 2, y: r.top + r.height / 2, box: rectOf(i) }
    }),
  }))

  const tabs = [...document.querySelectorAll('[role=tab]')].filter(strictShown).map(t => {
    const b = t.querySelector('button[aria-label="关闭"], button[aria-label="Close"]')
    let close = null
    if (b && strictShown(b)) { const r = b.getBoundingClientRect(); close = { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
    return {
      text: (t.innerText || '').replace(/\s+/g, ' ').trim(), selected: t.getAttribute('aria-selected') === 'true',
      paneId: t.closest('[data-dockkit-pane]')?.getAttribute('data-dockkit-pane') || null, box: rectOf(t), close,
    }
  })

  const panes = [...document.querySelectorAll('[data-dockkit-pane]')].filter(strictShown).map(p => ({
    id: p.getAttribute('data-dockkit-pane'), active: p.getAttribute('data-dockkit-pane-active'),
    box: rectOf(p),
    hasLongDoc: [...p.querySelectorAll('[data-v2-reader]')].some(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc'),
    readers: [...p.querySelectorAll('[data-v2-reader]')].length,
  }))

  const sidebarEl = document.querySelector('[data-sidebar-right-open]')
  const panelEl = document.querySelector('[data-sidebar-right-panel]')
  const sel = window.getSelection()
  const wsBtn = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '') === '选择工作区')
  const activeEl = document.activeElement

  return {
    at: Date.now(),
    viewport: { width: vw, height: vh, dpr: window.devicePixelRatio },
    url: location.href,
    workspace: wsBtn ? (wsBtn.innerText || '').replace(/\s+/g, ' ').trim() : null,
    sidebar: { openAttr: sidebarEl ? sidebarEl.getAttribute('data-sidebar-right-open') : null, open: sidebarEl ? sidebarEl.getAttribute('data-sidebar-right-open') === 'true' : false, mode: panelEl ? panelEl.getAttribute('data-sidebar-right-panel') : null },
    panes, readers, docks, progress, panels, pills, toasts, overlays, dialogs, menus, tabs, composer,
    selection: sel ? { text: sel.toString(), collapsed: sel.isCollapsed, rangeCount: sel.rangeCount, direction: sel.direction || null } : null,
    activeElement: activeEl ? { tag: activeEl.tagName, cls: String(activeEl.className || '').slice(0, 70), inComposer: !!(ce && (activeEl === ce || ce.contains(activeEl))), inDialog: !!activeEl.closest?.('[role=dialog]') } : null,
    keyOverlayCount: overlays.length,
  }
}

function pageClearDraft() {
  try {
    const rootEl = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc') || document.querySelector('[data-v2-reader]')
    if (!rootEl) return { ok: false, reason: 'no-reader' }
    const key = Object.keys(rootEl).find(k => k.startsWith('__reactFiber'))
    if (!key) return { ok: false, reason: 'no-react-fiber-key' }
    let fiber = rootEl[key]
    let depth = 0
    while (fiber && depth < 60) {
      const ia = fiber.memoizedProps && fiber.memoizedProps.inputActions
      if (ia && typeof ia.setDraft === 'function') {
        ia.setDraft('')
        return { ok: true, depth, hasInsertQuote: typeof ia.insertQuote === 'function' }
      }
      fiber = fiber.return
      depth++
    }
    return { ok: false, reason: 'no-inputActions' }
  } catch (error) { return { ok: false, reason: String(error) } }
}

function pagePatchInsertQuote(mode) {
  try {
    const rootEl = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc') || document.querySelector('[data-v2-reader]')
    if (!rootEl) return { ok: false, reason: 'no-reader' }
    const key = Object.keys(rootEl).find(k => k.startsWith('__reactFiber'))
    if (!key) return { ok: false, reason: 'no-react-fiber-key' }
    let fiber = rootEl[key]
    let depth = 0
    let ia = null
    while (fiber && depth < 60) {
      const candidate = fiber.memoizedProps && fiber.memoizedProps.inputActions
      if (candidate && typeof candidate.insertQuote === 'function' && typeof candidate.setDraft === 'function') { ia = candidate; break }
      fiber = fiber.return
      depth++
    }
    if (!ia) return { ok: false, reason: 'no-inputActions' }
    if (mode === 'patch') {
      if (!window.__lqQuoteHarness) {
        window.__lqQuoteHarness = { ia, original: ia.insertQuote, stub: function () { return false } }
      }
      const h = window.__lqQuoteHarness
      h.ia.insertQuote = h.stub
      return { ok: true, patched: h.ia.insertQuote === h.stub, depth }
    }
    if (mode === 'restore') {
      const h = window.__lqQuoteHarness
      if (!h || !h.ia) return { ok: false, reason: 'no-harness' }
      h.ia.insertQuote = h.original
      const restored = h.ia.insertQuote === h.original && h.ia.insertQuote !== h.stub
      delete window.__lqQuoteHarness
      return { ok: true, restored }
    }
    if (mode === 'status') {
      const h = window.__lqQuoteHarness
      return { ok: true, hasHarness: !!h, patched: !!(h && h.ia.insertQuote === h.stub) }
    }
    return { ok: false, reason: 'bad-mode' }
  } catch (error) { return { ok: false, reason: String(error) } }
}

function pageLocateSentence(title, which) {
  try {
    const reader = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === title && r.getClientRects().length > 0)
    if (!reader) return { ok: false, error: 'reader-not-found', title }
    const sc = reader.closest('[data-textpreview-body]') || reader
    const blocks = reader.querySelector('.v2-blocks')
    if (!blocks) return { ok: false, error: 'blocks-not-found', title }
    let prevScrollTop = sc.scrollTop
    if (which === 'first' || which === 'sentence2') {
      if (sc.scrollTop !== 0) sc.scrollTop = 0
    }
    const walker = document.createTreeWalker(blocks, NodeFilter.SHOW_TEXT)
    let target = null
    let n = null
    while ((n = walker.nextNode())) {
      const t = n.nodeValue.replace(/\s+/g, ' ').trim()
      if ((which === 'first' || which === 'sentence2') && t.startsWith('The operator guide recommends tracking compaction window')) { target = n; break }
      if (which === 'second' && t.startsWith('The consensus group periodically verifies that term fencing still holds after compaction')) { target = n; break }
    }
    if (!target) return { ok: false, error: 'text-not-found', which, title }
    const raw = target.nodeValue
    let start = 0
    let end = 0
    let expected = ''
    if (which === 'first' || which === 'second') {
      const m = /^[\s\S]*?[.!?](?=\s|$)/.exec(raw)
      expected = m ? m[0] : raw.slice(0, 160)
      start = 0
      end = expected.length
    } else if (which === 'sentence2') {
      const phrase = 'A consensus implementation should treat compaction window as a safety property and linearization point as a liveness property.'
      start = raw.indexOf(phrase)
      if (start < 0) return { ok: false, error: 'sentence2-not-found', title }
      end = start + phrase.length
      expected = phrase
    } else {
      return { ok: false, error: 'bad-which', which }
    }
    const range = document.createRange()
    range.setStart(target, start)
    range.setEnd(target, end)
    const rawRects = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1)
    if (!rawRects.length) return { ok: false, error: 'no-client-rects', which, title }
    const scRect = sc.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const f = rawRects[0]
    const l = rawRects[rawRects.length - 1]
    const sx = f.left + 1.5
    const sy = f.top + f.height / 2
    // End slightly past the last glyph's advance box: hitting at the vertical
    // centre of a narrow final punctuation glyph (e.g. ".") can otherwise map
    // to the previous character and drop the period from the selection.
    const ex = l.right + 1.5
    const ey = l.top + l.height / 2
    const hitStart = document.elementFromPoint(sx, sy)
    const hitEnd = document.elementFromPoint(ex, ey)
    const firstRect = { left: f.left, top: f.top, right: f.right, bottom: f.bottom, width: f.width, height: f.height }
    const lastRect = { left: l.left, top: l.top, right: l.right, bottom: l.bottom, width: l.width, height: l.height }
    return {
      ok: true, which, title, expected,
      rangeText: range.toString(),
      instance: reader.getAttribute('data-v2-instance'),
      firstRect, lastRect,
      rects: rawRects.map(r => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height })),
      pane: { left: scRect.left, top: scRect.top, right: scRect.right, bottom: scRect.bottom, width: scRect.width, height: scRect.height },
      vw, vh, sx, sy, ex, ey,
      prevScrollTop,
      scrollTop: Math.round(sc.scrollTop),
      startHitReader: !!(hitStart && hitStart.closest('[data-v2-reader]') === reader),
      endHitReader: !!(hitEnd && hitEnd.closest('[data-v2-reader]') === reader),
      startHit: hitStart ? { tag: hitStart.tagName, cls: String(hitStart.className || '').slice(0, 60) } : null,
      endHit: hitEnd ? { tag: hitEnd.tagName, cls: String(hitEnd.className || '').slice(0, 60) } : null,
      inViewport: firstRect.top >= 0 && firstRect.left >= 0 && lastRect.bottom <= vh && lastRect.right <= vw,
    }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageSelectionRects() {
  try {
    const sel = getSelection()
    if (!sel || sel.rangeCount !== 1) return { ok: false, error: 'no-single-range', rangeCount: sel ? sel.rangeCount : 0 }
    const range = sel.getRangeAt(0)
    if (!range || range.collapsed) return { ok: false, error: 'collapsed' }
    const raw = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1)
    if (!raw.length) return { ok: false, error: 'no-rects' }
    const f = raw[0]
    const l = raw[raw.length - 1]
    return {
      ok: true, text: sel.toString(), direction: sel.direction || null,
      firstRect: { left: f.left, top: f.top, right: f.right, bottom: f.bottom, width: f.width, height: f.height },
      lastRect: { left: l.left, top: l.top, right: l.right, bottom: l.bottom, width: l.width, height: l.height },
      rects: raw.length,
    }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageCenterBlock(title, which) {
  try {
    const reader = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === title && r.getClientRects().length > 0)
    if (!reader) return { ok: false, error: 'reader-not-found' }
    const blocks = reader.querySelector('.v2-blocks')
    const walker = document.createTreeWalker(blocks, NodeFilter.SHOW_TEXT)
    let target = null
    let n = null
    while ((n = walker.nextNode())) {
      if (n.nodeValue.replace(/\s+/g, ' ').trim().startsWith('The consensus group periodically verifies that term fencing still holds after compaction')) { target = n; break }
    }
    if (!target) return { ok: false, error: 'text-not-found' }
    const block = target.parentElement && target.parentElement.closest ? target.parentElement.closest('.v2-block') : null
    if (!block) return { ok: false, error: 'block-not-found' }
    block.scrollIntoView({ block: 'center', inline: 'nearest' })
    return { ok: true, scrollTop: Math.round((reader.closest('[data-textpreview-body]') || reader).scrollTop) }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageLocatePair(title, endOffset) {
  try {
    const reader = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === title && r.getClientRects().length > 0)
    if (!reader) return { ok: false, error: 'reader-not-found' }
    const sc = reader.closest('[data-textpreview-body]') || reader
    const blocks = reader.querySelector('.v2-blocks')
    if (!blocks) return { ok: false, error: 'blocks-not-found' }
    if (sc.scrollTop !== 0) sc.scrollTop = 0
    const walker = document.createTreeWalker(blocks, NodeFilter.SHOW_TEXT)
    let a = null
    let b = null
    let n = null
    while ((n = walker.nextNode())) {
      const t = n.nodeValue.replace(/\s+/g, ' ').trim()
      if (!a && t.startsWith('The operator guide recommends tracking compaction window')) { a = n; continue }
      if (a && t.startsWith('The consensus group periodically verifies that term fencing still holds after compaction')) { b = n; break }
    }
    if (!a || !b) return { ok: false, error: 'paragraph-texts-not-found', gotA: !!a, gotB: !!b }
    const range = document.createRange()
    range.setStart(a, 0)
    range.setEnd(b, endOffset)
    const sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const normText = value => String(value == null ? '' : value).replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/[ \t]+$/g, '')).join('\n').replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '').trim()
    const firstText = normText(a.nodeValue)
    const secondSlice = normText(String(b.nodeValue).slice(0, endOffset))
    return {
      ok: true, title, instance: reader.getAttribute('data-v2-instance'),
      rawLen: range.toString().length, raw: range.toString(),
      firstText, secondSlice, expectedQuoteText: firstText + '\n\n' + secondSlice,
      firstRect: (() => { const r = range.getClientRects()[0]; return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null })(),
      pane: (() => { const r = sc.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom } })(),
      scrollTop: Math.round(sc.scrollTop),
    }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageSelectPanelTitle() {
  try {
    const p = document.querySelector('[data-v2-panel="search"]')
    if (!p) return { ok: false, error: 'no-search-panel' }
    const el = p.querySelector('.v2-panel-title') || p.querySelector('.v2-search-count') || p
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let n = null
    while ((n = walker.nextNode())) { if (n.nodeValue.trim()) break }
    if (!n) return { ok: false, error: 'no-panel-text' }
    const r = document.createRange()
    r.setStart(n, 0)
    r.setEnd(n, n.nodeValue.length)
    const s = getSelection()
    s.removeAllRanges()
    s.addRange(r)
    return { ok: true, text: s.toString(), nodeText: n.nodeValue, elTag: el.tagName, elCls: String(el.className || '').slice(0, 60) }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageFindReaderTitle(title) {
  const reader = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === title && r.getClientRects().length > 0)
  if (!reader) return { ok: false, error: 'reader-not-found' }
  const el = reader.querySelector('.v2-title')
  if (!el) return { ok: false, error: 'title-not-found' }
  const r = el.getBoundingClientRect()
  const x = r.left + Math.min(r.width / 2, 120)
  const y = r.top + r.height / 2
  const h = document.elementFromPoint(x, y)
  return { ok: true, x, y, box: { left: r.left, top: r.top, width: r.width, height: r.height }, hitInsideReader: !!(h && h.closest('[data-v2-reader]') === reader), hitTag: h ? h.tagName : null, hitCls: h ? String(h.className || '').slice(0, 60) : null }
}

function pageScrollToFirstCode() {
  try {
    const reader = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc' && r.getClientRects().length > 0)
    if (!reader) return { ok: false, error: 'reader-not-found' }
    const pre = reader.querySelector('pre.v2-code')
    if (!pre) return { ok: false, error: 'code-block-not-found' }
    const block = pre.closest('.v2-block') || pre
    block.scrollIntoView({ block: 'center', inline: 'nearest' })
    const sc = reader.closest('[data-textpreview-body]') || reader
    return { ok: true, scrollTop: Math.round(sc.scrollTop), blockIndex: block.getAttribute('data-v2-block-index') || null, hydrated: block.hasAttribute('data-v2-hydrated'), hasCopy: !!pre.querySelector('.v2-copy') }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageForceSelectCodeLabel(kind) {
  try {
    const reader = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc' && r.getClientRects().length > 0)
    if (!reader) return { ok: false, error: 'reader-not-found' }
    const pre = reader.querySelector('pre.v2-code')
    if (!pre) return { ok: false, error: 'code-block-not-found' }
    const el = kind === 'copy' ? pre.querySelector('.v2-copy') : pre.querySelector('.v2-code-lang')
    if (!el) return { ok: false, error: 'label-not-found', kind }
    if (kind === 'copy') {
      if (!window.__lqCopyPrev) window.__lqCopyPrev = el.style.userSelect
      el.style.userSelect = 'text'
    } else {
      if (!window.__lqLangPrev) window.__lqLangPrev = el.style.userSelect
      el.style.userSelect = 'text'
    }
    const r = document.createRange()
    r.selectNodeContents(el)
    const s = getSelection()
    s.removeAllRanges()
    s.addRange(r)
    return { ok: true, kind, sel: s.toString(), rangeText: r.toString(), rangeCount: s.rangeCount, elTag: el.tagName, elCls: String(el.className || '').slice(0, 50) }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageRestoreCodeStyles() {
  try {
    const reader = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc' && r.getClientRects().length > 0)
    const pre = reader ? reader.querySelector('pre.v2-code') : null
    if (pre) {
      const copy = pre.querySelector('.v2-copy')
      const lang = pre.querySelector('.v2-code-lang')
      if (copy) copy.style.userSelect = window.__lqCopyPrev == null ? '' : window.__lqCopyPrev
      if (lang) lang.style.userSelect = window.__lqLangPrev == null ? '' : window.__lqLangPrev
    }
    delete window.__lqCopyPrev
    delete window.__lqLangPrev
    const s = getSelection()
    if (s) s.removeAllRanges()
    return { ok: true }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageResetScrollTop() {
  try {
    let n = 0
    for (const reader of document.querySelectorAll('[data-v2-reader]')) {
      const sc = reader.closest('[data-textpreview-body]')
      if (sc && sc.scrollTop !== 0) { sc.scrollTop = 0; n++ }
    }
    return { ok: true, count: n }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageReadDraft() {
  try {
    const key = Object.keys(localStorage).find(k => k.startsWith('dsh.conversation.session-'))
    if (!key) return { ok: false, error: 'no-session-storage-key' }
    const raw = localStorage.getItem(key)
    let parsed = null
    try { parsed = JSON.parse(raw) } catch (error) { return { ok: false, error: 'parse-failed', rawHead: String(raw).slice(0, 160) } }
    const draft = parsed && parsed.draft ? parsed.draft : null
    return {
      ok: true, key, rawLen: String(raw).length,
      hasDraft: !!draft,
      draftText: draft ? draft.text : null,
      quotes: draft && Array.isArray(draft.quotes) ? draft.quotes.map(q => ({ text: q.text, summary: q.summary == null ? null : q.summary })) : [],
      references: draft && Array.isArray(draft.references) ? draft.references.length : 0,
      rawHasEscapedNewline: String(raw).includes('\\n'),
    }
  } catch (error) { return { ok: false, error: String(error) } }
}

function pageClickableButton(label) {
  const strictShown = el => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    if (!(r.width > 0 && r.height > 0)) return false
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden') return false
    let p = el
    while (p && p.nodeType === 1) {
      if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') return false
      p = p.parentElement
    }
    return true
  }
  const onScreen = el => { const r = el.getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.right > 0 && r.bottom > 0 }
  const found = [...document.querySelectorAll('button')].filter(b => b.getAttribute('aria-label') === label && strictShown(b) && onScreen(b))
  if (!found.length) return { ok: false, error: 'button-not-found', label, all: [...document.querySelectorAll('button')].filter(b => b.getAttribute('aria-label') === label).map(b => ({ shown: strictShown(b), onScreen: onScreen(b), rect: (() => { const r = b.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } })() })) }
  const b = found.find(x => { const r = x.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return h && (h === x || x.contains(h)) }) || found[0]
  const r = b.getBoundingClientRect()
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const h = document.elementFromPoint(x, y)
  return { ok: true, x, y, label, box: { left: r.left, top: r.top, width: r.width, height: r.height }, hitOk: !!(h && (h === b || b.contains(h))), hitTag: h ? h.tagName : null, hitCls: h ? String(h.className || '').slice(0, 70) : null }
}

function pageDockButton(title, action) {
  const docks = [...document.querySelectorAll('.v2-dock')].filter(d => d.getClientRects().length > 0)
  const d = docks.find(x => ((x.querySelector('.v2-toolbar-title')?.innerText) || '').trim() === title)
  if (!d) return { ok: false, error: 'dock-not-found', title, docks: docks.map(x => ((x.querySelector('.v2-toolbar-title')?.innerText) || '').trim()) }
  const b = d.querySelector('[data-v2-action="' + action + '"]')
  if (!b) return { ok: false, error: 'dock-button-not-found', action }
  const r = b.getBoundingClientRect()
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const h = document.elementFromPoint(x, y)
  return { ok: true, x, y, action, title, label: b.getAttribute('aria-label'), box: { left: r.left, top: r.top, width: r.width, height: r.height }, hitOk: !!(h && (h === b || b.contains(h))), hitTag: h ? h.tagName : null, hitCls: h ? String(h.className || '').slice(0, 70) : null }
}

function pageMenuSettings() {
  const strictShown = el => {
    const r = el.getBoundingClientRect()
    if (!(r.width > 0 && r.height > 0)) return false
    let p = el
    while (p && p.nodeType === 1) {
      if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') return false
      p = p.parentElement
    }
    return true
  }
  const items = []
  for (const m of document.querySelectorAll('[role=menu]')) {
    if (!strictShown(m)) continue
    for (const i of m.querySelectorAll('[role=menuitem]')) {
      if (!strictShown(i)) continue
      const r = i.getBoundingClientRect()
      const x = r.left + r.width / 2
      const y = r.top + r.height / 2
      const h = document.elementFromPoint(x, y)
      items.push({ text: (i.innerText || '').replace(/\s+/g, ' ').trim(), x, y, hitOk: !!(h && (h === i || i.contains(h))), box: { left: r.left, top: r.top, width: r.width, height: r.height } })
    }
  }
  return { ok: items.length > 0, items }
}

/* ─────────────────────────────── Node-side helpers ─────────────────────────────── */

function slimState(s) {
  if (!s) return null
  return {
    at: new Date(s.at).toISOString(),
    viewport: s.viewport,
    sidebar: s.sidebar,
    panes: s.panes.map(p => ({ id: p.id, box: p.box, readers: p.readers })),
    readers: s.readers.map(r => ({ title: r.title, instance: r.instance, paneId: r.paneId, visible: r.visible, shown: r.shown, blocks: r.blocks, scrollerBox: r.scrollerBox, scrollTop: r.scrollTop })),
    docks: s.docks.map(d => ({ title: d.title, instance: d.instance, visible: d.visible, box: d.box, hitCenter: d.hitCenter ? { tag: d.hitCenter.tag, cls: d.hitCenter.cls, inDock: d.hitCenter.inDock, dockInst: d.hitCenter.dockInst, inOverlay: d.hitCenter.inOverlay, inDialog: d.hitCenter.inDialog, hostOverlay: d.hitCenter.hostOverlay } : null })),
    progress: s.progress.map(p => ({ instance: p.instance, visible: p.visible, box: p.box })),
    panels: s.panels.map(p => ({ type: p.type, visible: p.visible, box: p.box, title: p.title, hasSearchInput: p.hasSearchInput, searchInput: p.searchInput ? { value: p.searchInput.value, selectionStart: p.searchInput.selectionStart, selectionEnd: p.searchInput.selectionEnd, selectedText: p.searchInput.selectedText, active: p.searchInput.active } : null })),
    pills: s.pills.map(p => ({ instance: p.instance, visible: p.visible, text: p.text, aria: p.aria, title: p.title, z: p.z, box: p.box, hit: p.hit ? { tag: p.hit.tag, cls: p.hit.cls, inPill: p.hit.inPill, inOverlay: p.hit.inOverlay, hostOverlay: p.hit.hostOverlay } : null })),
    toasts: s.toasts,
    overlays: s.overlays,
    dialogs: s.dialogs.map(d => ({ cls: d.cls, modal: d.modal, text: d.text.slice(0, 90) })),
    composer: s.composer.exists ? { exists: true, editable: s.composer.editable, text: s.composer.text.slice(0, 160), quotes: s.composer.quotes.map(q => ({ innerText: q.innerText.slice(0, 80), textContent: q.textContent.slice(0, 120) })), previews: s.composer.previews.map(p => ({ innerText: p.innerText.slice(0, 80), textContent: p.textContent.slice(0, 120) })), activeInComposer: s.composer.activeInComposer } : { exists: false },
    selection: s.selection ? { text: s.selection.text.slice(0, 100), collapsed: s.selection.collapsed, rangeCount: s.selection.rangeCount, direction: s.selection.direction } : null,
    menus: s.menus.map(m => ({ items: m.items.map(i => i.text) })),
    tabs: s.tabs.map(t => ({ text: t.text, selected: t.selected, paneId: t.paneId })),
  }
}

function alignment(s, title) {
  const reader = s.readers.find(r => r.title === title && r.visible) || null
  const dock = s.docks.find(d => d.title === title && d.visible) || null
  const progress = reader ? (s.progress.find(p => p.instance === reader.instance && p.visible) || null) : null
  const diff = (a, b) => (a && b ? { left: round(a.left - b.left), top: round(a.top - b.top), width: round(a.width - b.width), right: round(a.right - b.right), bottom: round(a.bottom - b.bottom) } : null)
  const dockDelta = reader && dock ? diff(dock.box, reader.scrollerBox) : null
  const progressDelta = reader && progress && dock ? { left: round(progress.box.left - dock.box.left), width: round(progress.box.width - dock.box.width), relTop: round(progress.box.top - dock.box.bottom) } : null
  const near = (v, tol = TOL) => v != null && Math.abs(v) <= tol
  return {
    title,
    reader, dock, progress,
    dockDelta, progressDelta,
    dockAligned: !!dock && !!reader && near(dockDelta.left) && near(dockDelta.top) && near(dockDelta.width) && near(dockDelta.right),
    progressAligned: !!progress && near(progressDelta.left) && near(progressDelta.width) && near(progressDelta.relTop),
    dockCenterHitOwn: !!(dock && dock.hitCenter && dock.hitCenter.inDock && dock.hitCenter.dockInst === reader.instance),
    dockTopHitOwn: !!(dock && dock.hitAtTop && dock.hitAtTop.inDock && dock.hitAtTop.dockInst === reader.instance),
  }
}

async function findButton(label) { return evalPage(pageClickableButton, label) }
async function findDockButton(title, action) { return evalPage(pageDockButton, title, action) }

async function clickButtonByLabel(label, { waitMs = 0, required = true } = {}) {
  const b = await findButton(label)
  if (!b.ok) {
    if (required) throw new Error(`button "${label}" not found/clickable: ${JSON.stringify(b)}`)
    return { ok: false, info: b }
  }
  await clickAt(b.x, b.y, 'button:' + label, { waitMs })
  return { ok: true, info: b }
}

async function clickDockButton(title, action, { waitMs = 0 } = {}) {
  const b = await findDockButton(title, action)
  if (!b.ok) throw new Error(`dock button ${title}/${action} not found: ${JSON.stringify(b)}`)
  await clickAt(b.x, b.y, `dock:${title}/${action}`, { waitMs })
  return b
}

/* ─────────────────────────────── setup / normalization ─────────────────────────────── */

async function dismissOnboarding() {
  let seen = null
  let clicks = 0
  let lastDialog = null
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const d = await evalPage(pageFindDialog)
    if (d && d.found) {
      lastDialog = d
      if (!d.close) return { seen: true, text: d.text.slice(0, 140), close: false, clicks, reason: 'no-close-button' }
      seen = { text: d.text.slice(0, 160), modal: d.modal }
      await clickAt(d.close.x, d.close.y, 'dismiss-host-dialog', { waitMs: 650 })
      clicks++
      if (clicks >= 3) break
      continue
    }
    if (seen) break
    await sleep(150)
  }
  await sleep(350)
  const remaining = await evalPage(pageFindDialog)
  return { seen: !!seen, text: seen ? seen.text : null, clicks, closed: !(remaining && remaining.found), remainingText: remaining && remaining.found ? remaining.text.slice(0, 120) : null, lastDialogText: lastDialog ? lastDialog.text.slice(0, 140) : null }
}

async function findPaneCard(paneIndex, pattern) {
  const panes = await evalPage(() => [...document.querySelectorAll('[data-dockkit-pane]')].filter(p => { const r = p.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(p => p.getAttribute('data-dockkit-pane')))
  const paneId = panes[paneIndex]
  if (!paneId) return null
  return evalPage((paneId, patternSrc) => {
    const pane = [...document.querySelectorAll('[data-dockkit-pane]')].find(p => p.getAttribute('data-dockkit-pane') === paneId)
    if (!pane) return null
    const re = new RegExp(patternSrc)
    const b = [...pane.querySelectorAll('button')].find(b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && re.test((b.innerText || '').replace(/\s+/g, ' ').trim()) })
    if (!b) return null
    const r = b.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (b.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80), paneId }
  }, paneId, pattern.source || String(pattern))
}

async function findPaneTab(paneIndex, text) {
  return evalPage((paneIndex, text) => {
    const shown = el => { const r = el.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false; let p = el; while (p && p.nodeType === 1) { if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') return false; p = p.parentElement } return true }
    const panes = [...document.querySelectorAll('[data-dockkit-pane]')].filter(p => { const r = p.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    const pane = panes[paneIndex]
    if (!pane) return null
    const tab = [...pane.querySelectorAll('[role=tab]')].filter(shown).find(t => (t.innerText || '').replace(/\s+/g, ' ').trim() === text)
    if (!tab) return null
    const r = tab.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, text, selected: tab.getAttribute('aria-selected') === 'true' }
  }, paneIndex, text)
}

async function findFileRow(paneIndex, file) {
  return evalPage((paneIndex, file) => {
    const shown = el => { const r = el.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false; let p = el; while (p && p.nodeType === 1) { if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') return false; p = p.parentElement } return true }
    const panes = [...document.querySelectorAll('[data-dockkit-pane]')].filter(p => { const r = p.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    const pane = panes[paneIndex]
    if (!pane) return null
    const row = [...pane.querySelectorAll('button')].filter(shown).find(b => (b.innerText || '').replace(/\s+/g, ' ').trim() === file)
    if (!row) return null
    const r = row.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: file, paneId: pane.getAttribute('data-dockkit-pane') }
  }, paneIndex, file)
}

async function closeExtraPaneTab(extraPaneId) {
  return evalPage(paneId => {
    const shown = el => { const r = el.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false; let p = el; while (p && p.nodeType === 1) { if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') return false; p = p.parentElement } return true }
    const pane = [...document.querySelectorAll('[data-dockkit-pane]')].find(p => p.getAttribute('data-dockkit-pane') === paneId)
    if (!pane) return null
    const tabs = [...pane.querySelectorAll('[role=tab]')].filter(shown)
    for (const t of tabs.reverse()) {
      const b = t.querySelector('button[aria-label="关闭"], button[aria-label="Close"]')
      if (b && shown(b)) { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, tab: (t.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40), paneId } }
    }
    return null
  }, extraPaneId)
}

async function openDocInPane(paneIndex, file) {
  const title = file.replace(/\.md$/i, '')
  // focus existing tab if present
  let tab = await findPaneTab(paneIndex, file)
  if (tab) {
    await clickAt(tab.x, tab.y, 'focus-tab:' + file, { waitMs: 700 })
    const has = await waitFor((t) => [...document.querySelectorAll('[data-v2-reader]')].some(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === t && r.getClientRects().length > 0), [title], { timeoutMs: 8000, label: 'reader-after-focus-tab' })
    if (has.ok) return { ok: true, via: 'tab' }
  }
  let row = await findFileRow(paneIndex, file)
  if (!row) {
    tab = await findPaneTab(paneIndex, '文件')
    if (tab) await clickAt(tab.x, tab.y, 'focus-files-tab', { waitMs: 650 })
    else {
      const card = await findPaneCard(paneIndex, /工作区文件/)
      if (card) await clickAt(card.x, card.y, 'open-workspace-files-card', { waitMs: 1000 })
    }
    row = await findFileRow(paneIndex, file)
    if (!row) {
      tab = await findPaneTab(paneIndex, '文件')
      if (tab) await clickAt(tab.x, tab.y, 'focus-files-tab-retry', { waitMs: 700 })
      row = await findFileRow(paneIndex, file)
    }
  }
  if (!row) return { ok: false, reason: 'file-row-not-found', file, paneIndex }
  await clickAt(row.x, row.y, 'file-row:' + file, { waitMs: 0 })
  const has = await waitFor((t) => [...document.querySelectorAll('[data-v2-reader]')].some(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === t && r.getClientRects().length > 0 && r.querySelectorAll('.v2-block').length > 0), [title], { timeoutMs: 30000, intervalMs: 200, label: 'reader-' + title })
  return { ok: has.ok, via: 'files', waitedMs: has.waitedMs }
}

async function normalizeLayout() {
  const trace = []
  for (let attempt = 1; attempt <= 14; attempt++) {
    const s = await snapshot()
    const step = { attempt }
    if (s.sidebar.open !== true) {
      const b = await findButton('打开右侧边栏')
      step.action = 'open-sidebar'
      if (!b.ok) { trace.push({ ...step, ok: false, info: b }); return { ok: false, trace, state: slimState(s) } }
      await clickAt(b.x, b.y, 'normalize-open-sidebar', { waitMs: 950 })
      trace.push(step)
      continue
    }
    if (s.sidebar.mode === 'fullscreen') {
      const b = await findButton('退出全屏')
      if (b.ok) {
        await clickAt(b.x, b.y, 'normalize-exit-fullscreen', { waitMs: 950 })
        trace.push({ ...step, action: 'exit-fullscreen' })
        continue
      }
    }
    const shownPanes = s.panes.filter(p => p.id)
    const longDoc = s.readers.find(r => r.title === PRIMARY_TITLE && r.visible)
    if (shownPanes.length > 1) {
      const extra = shownPanes.find(p => !longDoc || p.id !== longDoc.paneId) || shownPanes[shownPanes.length - 1]
      const closer = await closeExtraPaneTab(extra.id)
      step.action = 'close-extra-pane-tab'
      step.extraPane = extra.id
      if (!closer) { trace.push({ ...step, ok: false }); return { ok: false, reason: 'no-tab-closer', trace, state: slimState(s) } }
      await clickAt(closer.x, closer.y, 'normalize-close-extra-tab:' + (closer.tab || ''), { waitMs: 800 })
      trace.push({ ...step, tab: closer.tab })
      continue
    }
    if (!longDoc) {
      step.action = 'open-long-doc'
      const opened = await openDocInPane(0, PRIMARY_DOC)
      trace.push({ ...step, ...opened })
      if (!opened.ok) return { ok: false, reason: 'could-not-open-long-doc', trace, state: slimState(await snapshot()) }
      continue
    }
    if (shownPanes.length === 1 && longDoc && s.sidebar.mode !== 'fullscreen') {
      trace.push({ ...step, action: 'done' })
      return { ok: true, trace, state: slimState(s) }
    }
    trace.push({ ...step, action: 'wait' })
    await sleep(400)
  }
  return { ok: false, reason: 'attempts-exhausted', trace, state: slimState(await snapshot()) }
}

async function clearDraft() {
  let result = await evalPage(pageClearDraft)
  instrument('setDraft-empty', { via: 'Reader props.inputActions.setDraft("") through React fiber', result })
  if (result.ok) {
    const clean = await waitFor(() => {
      const ce = document.querySelector('[data-composer-input]')
      if (!ce) return false
      return ce.querySelectorAll('[data-composer-quote]').length === 0 && (ce.innerText || '').trim() === ''
    }, [], { timeoutMs: 2500, label: 'draft-cleared' })
    if (clean.ok) return { ok: true, via: 'setDraft', result }
  }
  // fallback: real keyboard inside composer
  const b = await evalPage(() => { const ce = document.querySelector('[data-composer-input]'); if (!ce) return null; const r = ce.getBoundingClientRect(); return { x: r.left + Math.min(60, r.width / 3), y: r.top + r.height / 2 } })
  if (!b) return { ok: false, via: 'none', result }
  await clickAt(b.x, b.y, 'clear-draft-focus-composer')
  await pressCtrlA()
  await pressBackspace()
  const clean = await waitFor(() => {
    const ce = document.querySelector('[data-composer-input]')
    return !!ce && ce.querySelectorAll('[data-composer-quote]').length === 0 && (ce.innerText || '').trim() === ''
  }, [], { timeoutMs: 2000, label: 'draft-cleared-keyboard-fallback' })
  return { ok: clean.ok, via: 'keyboard-fallback', result }
}

async function locate(title, which) {
  if (which === 'second') {
    await evalPage(pageCenterBlock, title, which)
    await sleep(700)
  }
  let loc = await evalPage(pageLocateSentence, title, which)
  if (loc.ok && loc.prevScrollTop > 0) {
    await sleep(350)
    loc = await evalPage(pageLocateSentence, title, which)
  }
  return loc
}

function assertLoc(loc, label) {
  if (!loc || !loc.ok) throw new Error(`${label}: could not locate selection target: ${JSON.stringify(loc)}`)
  if (!loc.startHitReader || !loc.endHitReader) throw new Error(`${label}: selection endpoints are not hittable in the reader: ${JSON.stringify({ startHit: loc.startHit, endHit: loc.endHit })}`)
  if (!loc.inViewport) throw new Error(`${label}: target sentence is not fully in viewport: ${JSON.stringify({ first: loc.firstRect, last: loc.lastRect, vw: loc.vw, vh: loc.vh })}`)
  return loc
}

/* ─────────────────────────────── selection / pill helpers ─────────────────────────────── */

async function waitPill(timeoutMs = 3000) {
  const r = await waitFor(() => {
    const p = document.querySelector('.v2-quote-action')
    if (!p) return false
    const b = p.getBoundingClientRect()
    return b.width > 0 && b.height > 0
  }, [], { timeoutMs, label: 'quote-pill-visible' })
  await sleep(180)
  return r.ok
}

async function waitPillGone(timeoutMs = 2500) {
  const r = await waitFor(() => {
    const ps = [...document.querySelectorAll('.v2-quote-action')]
    return ps.every(p => { const b = p.getBoundingClientRect(); return !(b.width > 0 && b.height > 0) })
  }, [], { timeoutMs, label: 'quote-pill-gone' })
  return r.ok
}

function pillGeometry(loc, pill) {
  if (!loc || !pill || !pill.box) return null
  const b = pill.box
  const p = loc.pane
  return {
    topBelowLast: round(b.top - loc.lastRect.bottom),
    rightAlignLast: round(b.right - loc.lastRect.right),
    leftAlignFirst: round(b.left - loc.firstRect.left),
    topAboveFirst: round(loc.firstRect.top - b.bottom),
    insidePane: b.left >= p.left - 1.5 && b.right <= p.right + 1.5 && b.top >= p.top - 1.5 && b.bottom <= p.bottom + 1.5,
    insideViewport: b.left >= -1 && b.top >= -1 && b.right <= loc.vw + 1 && b.bottom <= loc.vh + 1,
  }
}

const visiblePills = s => s.pills.filter(p => p.visible)
const shownPanes = s => s.panes.filter(p => p.id)

/* ─────────────────────────────── MAIN ─────────────────────────────── */

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(HELP)
    if (opts.badOption) process.exitCode = 2
    return
  }
  OUT_DIR = join(BENCH_ROOT, 'out', 'layers-quote-' + opts.tag)
  mkdirSync(OUT_DIR, { recursive: true })
  const startedAt = new Date()
  START_MS = startedAt.getTime()
  const report = {
    scriptVersion: SCRIPT_VERSION, tag: opts.tag, outDir: OUT_DIR,
    options: { reload: opts.reload, restore: opts.restore }, startedAt: startedAt.toISOString(),
  }
  let fatalError = null
  const M = { sections: {} }
  const timeline = []
  let initialViewport = null
  let restoreResult = null
  let errorsDuringRun = []
  let cleanupErrorStart = 0

  try {
    /* ── 0. connect + baseline ── */
    stage.current = 'setup'
    const conn = await connect()
    cdp = conn.cdp
    pageErrors = conn.errors
    report.target = { url: conn.target.url, id: conn.target.id }
    event('connected')
    if (opts.reload) {
      await reloadPage()
      event('reloaded')
    }
    const ready = await waitFor(pageAppReady, [], { timeoutMs: 30000, label: 'app-ready' })
    if (!ready.ok) throw new Error('app did not become ready after reload')
    await sleep(500)
    const onboarding = await dismissOnboarding()
    report.onboarding = onboarding
    event('onboarding-handled', onboarding)
    await sleep(500)
    report.pageErrorsBeforeBaseline = pageErrors.length
    pageErrors.length = 0
    const baselineAt = Date.now()

    await waitFor(() => {
      const r = [...document.querySelectorAll('[data-v2-reader]')].some(x => ((x.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc' && x.querySelectorAll('.v2-block').length > 0)
      return r
    }, [], { timeoutMs: 25000, intervalMs: 200, label: 'primary-reader-initial' })

    const normResult = await normalizeLayout()
    report.normalizeInitial = normResult
    if (!normResult.ok) throw new Error('could not normalize page to editable session with long-doc open: ' + JSON.stringify(normResult).slice(0, 1200))
    await sleep(750)

    const clearedInitial = await clearDraft()
    report.initialDraftClear = clearedInitial
    await sleep(350)
    let s = await snapshot()
    const initial = slimState(s)
    initialViewport = { ...s.viewport }
    report.initial = initial
    report.workspace = s.workspace
    report.viewport = s.viewport
    try {
      const st = statSync(join(REPO_ROOT, 'lib', 'client.js'))
      report.lib = { path: 'lib/client.js', bytes: st.size, kib: round(st.size / 1024, 1), mtime: st.mtime.toISOString() }
    } catch { /* optional build info */ }
    report.baselineAt = new Date(baselineAt).toISOString()
    timeline.push({ step: 'baseline-ready', atMs: Date.now() - START_MS, onboarding, normalize: normResult.trace, draftClear: clearedInitial.via })

    addCheck('setup-editable-session-in-workspace', 'setup',
      !!s.composer.exists && s.composer.editable === true && String(s.workspace || '').includes(WORKSPACE),
      { composerExists: true, composerEditable: true, workspaceIncludes: WORKSPACE },
      { composerExists: s.composer.exists, composerEditable: s.composer.editable, workspace: s.workspace, composerRole: s.composer.role })
    addCheck('setup-single-long-doc-open', 'setup',
      s.sidebar.open === true && s.sidebar.mode !== 'fullscreen' && shownPanes(s).length === 1 && s.readers.some(r => r.title === PRIMARY_TITLE && r.visible && r.blocks > 0) && alignment(s, PRIMARY_TITLE).dockAligned,
      { sidebarOpen: true, mode: 'push', panes: 1, reader: PRIMARY_TITLE, dockAligned: true },
      { sidebar: s.sidebar, panes: shownPanes(s).length, readers: s.readers.map(r => ({ title: r.title, visible: r.visible, blocks: r.blocks })), align: alignment(s, PRIMARY_TITLE) })
    addCheck('setup-draft-cleared', 'setup',
      clearedInitial.ok && s.composer.exists && s.composer.quotes.length === 0 && String(s.composer.text || '').trim() === '',
      { cleared: true, composerEmpty: true, quotes: 0 },
      { cleared: clearedInitial, composerText: s.composer.text, quotes: s.composer.quotes.length })
    await shot('00-initial.png')
    M.sections.initial = { ...initial, baselineAt: report.baselineAt }

    /* ── 1. sidebar collapse / expand ── */
    stage.current = 'collapse-expand'
    timeline.push({ step: 'collapse-expand-start', atMs: Date.now() - START_MS })
    const sBeforeCollapse = await snapshot()
    const primaryBefore = alignment(sBeforeCollapse, PRIMARY_TITLE)
    const oldDockBox = primaryBefore.dock ? primaryBefore.dock.box : null
    const oldDockCenter = primaryBefore.dock && primaryBefore.dock.center ? primaryBefore.dock.center : null
    await clickButtonByLabel('收起右侧边栏', { waitMs: 0 })
    await sleep(1250)
    const sCollapsed = await snapshot()
    const collapseHit = oldDockCenter ? await evalPage((x, y) => {
      const h = document.elementFromPoint(x, y)
      if (!h) return { tag: null, cls: null, inDock: false, inPill: false, inProgress: false, inPanel: false, inReader: false }
      return { tag: h.tagName, cls: String(h.className || '').slice(0, 80), inDock: !!h.closest('.v2-dock'), inPill: !!h.closest('.v2-quote-action'), inProgress: !!h.closest('.v2-progress'), inPanel: !!h.closest('[data-v2-panel]'), inReader: !!h.closest('[data-v2-reader]') }
    }, oldDockCenter.x, oldDockCenter.y) : null
    const collapsedChrome = {
      docks: sCollapsed.docks.filter(d => d.visible).length, dockTotal: sCollapsed.docks.length,
      progress: sCollapsed.progress.filter(p => p.visible).length, progressTotal: sCollapsed.progress.length,
      panels: sCollapsed.panels.filter(p => p.visible).length, pills: sCollapsed.pills.filter(p => p.visible).length, pillsTotal: sCollapsed.pills.length,
      toasts: sCollapsed.toasts.filter(t => t.visible).length,
      readerMounted: sCollapsed.readers.length, readerVisible: sCollapsed.readers.filter(r => r.visible).length,
      hitAtOldDockCenter: collapseHit,
    }
    M.sections.collapse = { before: slimState(sBeforeCollapse), collapsed: slimState(sCollapsed), chrome: collapsedChrome }
    await shot('01-sidebar-collapsed.png')
    addCheck('collapse-hides-all-reader-chrome', 'collapse',
      collapsedChrome.docks === 0 && collapsedChrome.progress === 0 && collapsedChrome.panels === 0 && collapsedChrome.pills === 0 && collapsedChrome.toasts === 0 && collapsedChrome.readerVisible === 0 && (!collapseHit || (!collapseHit.inDock && !collapseHit.inPill && !collapseHit.inProgress && !collapseHit.inPanel)),
      { visibleDocks: 0, visibleProgress: 0, visiblePanels: 0, visiblePills: 0, visibleReader: 0, oldDockCenterHitsChrome: false },
      collapsedChrome,
      'Sidebar may unmount the reader (observed) or keep it mounted offscreen; either is acceptable as long as no chrome/reader is visible and old dock center no longer hits chrome.')
    addCheck('collapse-sidebar-marked-closed', 'collapse', sCollapsed.sidebar.open !== true, { sidebarOpen: false }, { sidebar: sCollapsed.sidebar })

    // shortcuts while collapsed
    await installKeyLog()
    await resetKeyLog()
    await pressCtrlF('collapsed-ctrl-f')
    await sleep(200)
    const sCollapsedF = await snapshot()
    await pressSlash('collapsed-slash')
    await sleep(200)
    const sCollapsedSlash = await snapshot()
    const collapsedKeyLog = await readKeyLog()
    const collapsedShortcutActual = {
      panelsAfterCtrlF: sCollapsedF.panels.length, panelsAfterSlash: sCollapsedSlash.panels.length,
      searchInputs: (await ev(`document.querySelectorAll('.v2-search-input').length`)),
      sidebarOpenAfter: sCollapsedSlash.sidebar.open,
      readerVisibleAfter: sCollapsedSlash.readers.filter(r => r.visible).length,
      dockVisibleAfter: sCollapsedSlash.docks.filter(d => d.visible).length,
      keyLog: collapsedKeyLog,
    }
    M.sections.collapsedShortcuts = collapsedShortcutActual
    addCheck('collapsed-shortcuts-open-no-reader-search', 'collapse',
      collapsedShortcutActual.panelsAfterCtrlF === 0 && collapsedShortcutActual.panelsAfterSlash === 0 && collapsedShortcutActual.searchInputs === 0 && collapsedShortcutActual.sidebarOpenAfter !== true,
      { panelsAfterCtrlF: 0, panelsAfterSlash: 0, searchInputs: 0, sidebarStillClosed: true },
      collapsedShortcutActual)

    // expand
    await clickButtonByLabel('打开右侧边栏', { waitMs: 0 })
    await sleep(1300)
    const sExpanded = await snapshot()
    const expandedAlign = alignment(sExpanded, PRIMARY_TITLE)
    M.sections.expand = { expanded: slimState(sExpanded), align: expandedAlign }
    await shot('02-sidebar-expanded.png')
    addCheck('expand-dock-aligned-to-scroller', 'collapse',
      sExpanded.sidebar.open === true && expandedAlign.reader && expandedAlign.reader.visible && expandedAlign.dock && expandedAlign.dock.visible && expandedAlign.dock.title === PRIMARY_TITLE && expandedAlign.dockAligned,
      { sidebarOpen: true, dockTitle: PRIMARY_TITLE, dockDelta: { left: 0, top: 0, width: 0 } },
      { sidebar: sExpanded.sidebar, reader: expandedAlign.reader ? { visible: expandedAlign.reader.visible, scrollerBox: expandedAlign.reader.scrollerBox } : null, dock: expandedAlign.dock ? { title: expandedAlign.dock.title, visible: expandedAlign.dock.visible, box: expandedAlign.dock.box } : null, dockDelta: expandedAlign.dockDelta })
    addCheck('expand-dock-hittable-at-top-and-center', 'collapse',
      expandedAlign.dockCenterHitOwn && expandedAlign.dockTopHitOwn,
      { dockCenterHitsOwnDock: true, scrollerTopHitsOwnDock: true },
      { dockCenterHit: expandedAlign.dock ? expandedAlign.dock.hitCenter : null, dockTopHit: expandedAlign.dock ? expandedAlign.dock.hitAtTop : null })
    addCheck('expand-progress-aligned', 'collapse',
      expandedAlign.progressAligned,
      { progressDelta: { left: 0, width: 0, relTop: 0 } },
      { progress: expandedAlign.progress ? { visible: expandedAlign.progress.visible, box: expandedAlign.progress.box } : null, progressDelta: expandedAlign.progressDelta })

    // Ctrl+F / "/" work again after expanding
    const sExpF0 = await snapshot()
    await pressCtrlF('expanded-ctrl-f')
    await sleep(350)
    const sExpF = await snapshot()
    const ctrlFOpen = sExpF.panels.some(p => p.type === 'search' && p.visible) && sExpF.panels.some(p => p.type === 'search' && p.searchInput)
    await pressEscape('expanded-search-escape')
    await sleep(250)
    const sExpFClosed = await snapshot()
    await pressSlash('expanded-slash')
    await sleep(350)
    const sExpSlash = await snapshot()
    const slashOpen = sExpSlash.panels.some(p => p.type === 'search' && p.visible) && sExpSlash.panels.some(p => p.type === 'search' && p.searchInput)
    await pressEscape('expanded-search-escape-2')
    await sleep(250)
    const sExpSlashClosed = await snapshot()
    addCheck('expand-ctrl-f-restores-reader-search', 'collapse',
      ctrlFOpen && sExpFClosed.panels.filter(p => p.visible).length === 0,
      { searchPanelOpensOnCtrlF: true, closesOnEscape: true },
      { afterCtrlF: sExpF.panels, afterEscape: sExpFClosed.panels.length })
    addCheck('expand-slash-restores-reader-search', 'collapse',
      slashOpen && sExpSlashClosed.panels.filter(p => p.visible).length === 0,
      { searchPanelOpensOnSlash: true, closesOnEscape: true },
      { afterSlash: sExpSlash.panels, afterEscape: sExpSlashClosed.panels.length })
    timeline.push({ step: 'collapse-expand-done', atMs: Date.now() - START_MS, expandedAlign: { dockDelta: expandedAlign.dockDelta, progressDelta: expandedAlign.progressDelta } })

    /* ── 2. settings modal layer + keyboard gate ── */
    stage.current = 'settings-layer-keyboard'
    // real selection pill first
    const locSettings = assertLoc(await locate(PRIMARY_TITLE, 'first'), 'settings-pill')
    await dragReal(locSettings.sx, locSettings.sy, locSettings.ex, locSettings.ey, { label: 'drag-pill-before-settings' })
    await waitPill()
    await sleep(250)
    const sPillBeforeSettings = await snapshot()
    const pillBefore = visiblePills(sPillBeforeSettings)[0] || null
    // open account menu -> settings
    await clickButtonByLabel('账号菜单', { waitMs: 0 })
    await sleep(700)
    const menu = await evalPage(pageMenuSettings)
    M.sections.settingsMenu = menu
    const settingsItem = menu.items.find(i => i.text.startsWith('设置'))
    if (!settingsItem) throw new Error('settings menu item not found: ' + JSON.stringify(menu))
    await clickAt(settingsItem.x, settingsItem.y, 'menu:settings', { waitMs: 1200 })
    await sleep(350)
    const sSettings = await snapshot()
    const settingsDialog = sSettings.dialogs.find(d => d.modal === 'true') || sSettings.dialogs[0] || null
    const settingsOverlay = sSettings.overlays.find(o => o.hasDialog) || sSettings.overlays[0] || null
    const dockUnderSettings = sSettings.docks.find(d => d.title === PRIMARY_TITLE) || sSettings.docks[0] || null
    const hitSettingsDock = dockUnderSettings ? await evalPage((x, y) => {
      const h = document.elementFromPoint(x, y)
      if (!h) return null
      return { tag: h.tagName, cls: String(h.className || '').slice(0, 90), inDock: !!h.closest('.v2-dock'), inDialog: !!h.closest('[role=dialog]'), inOverlay: !!h.closest('[class*="_overlay"]') }
    }, dockUnderSettings.center.x, dockUnderSettings.center.y) : null
    M.sections.settings = { pillBefore, dock: dockUnderSettings ? { box: dockUnderSettings.box, hitCenter: dockUnderSettings.hitCenter } : null, settingsOpen: slimState(sSettings) }
    await shot('03-settings-open.png')
    addCheck('settings-host-modal-open-at-z1000', 'settings',
      !!settingsDialog && settingsDialog.modal === 'true' && !!settingsOverlay && settingsOverlay.zNum === 1000,
      { modalDialog: true, overlayZ: 1000, dialogTextStartsWith: '设置' },
      { dialog: settingsDialog, overlay: settingsOverlay })
    addCheck('settings-overlay-mask-rgba-0-0-0-0.24', 'settings',
      !!settingsOverlay && settingsOverlay.masks.some(m => /rgba\(0, 0, 0, 0\.24\)/.test(m.bg)),
      { maskBackground: 'rgba(0, 0, 0, 0.24)' },
      { masks: settingsOverlay ? settingsOverlay.masks : null, overlayClass: settingsOverlay ? settingsOverlay.cls : null })
    addCheck('settings-open-dock-present-but-covered', 'settings',
      !!dockUnderSettings && dockUnderSettings.visible && dockUnderSettings.shown && !!hitSettingsDock && !hitSettingsDock.inDock && (hitSettingsDock.inOverlay || hitSettingsDock.inDialog),
      { dockInDom: true, dockCenterHitsHostOverlayNotDock: true },
      { dockShown: dockUnderSettings ? dockUnderSettings.shown : null, dockVisible: dockUnderSettings ? dockUnderSettings.visible : null, hitAtDockCenter: hitSettingsDock, dockZ: dockUnderSettings ? dockUnderSettings.z : null, overlayZ: settingsOverlay ? settingsOverlay.z : null })

    // selection while settings open: reader still shows its pill (z 64) but host overlay (z 1000) must win hit-testing
    const pillUnderSelection = await evalPage(() => {
      const reader = [...document.querySelectorAll('[data-v2-reader]')].find(r => ((r.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc' && r.getClientRects().length > 0)
      const blocks = reader ? reader.querySelector('.v2-blocks') : null
      if (!blocks) return { ok: false, error: 'no-reader-blocks' }
      const sc = reader.closest('[data-textpreview-body]') || reader
      if (sc.scrollTop !== 0) sc.scrollTop = 0
      const walker = document.createTreeWalker(blocks, NodeFilter.SHOW_TEXT)
      let n = null
      let target = null
      while ((n = walker.nextNode())) {
        const t = n.nodeValue.replace(/\s+/g, ' ').trim()
        if (t.startsWith('The consensus group periodically verifies that term fencing still holds after compaction')) { target = n; break }
      }
      if (!target) return { ok: false, error: 'no-second-paragraph' }
      const raw = target.nodeValue
      const m = /^[\s\S]*?[.!?](?=\s|$)/.exec(raw)
      const sentence = m ? m[0] : raw.slice(0, 100)
      const range = document.createRange()
      range.setStart(target, 0)
      range.setEnd(target, sentence.length)
      const sel = getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      return { ok: true, sentence, selection: sel.toString().slice(0, 100) }
    })
    instrument('programmatic-selection-under-settings', pillUnderSelection)
    await sleep(750)
    const sPillUnderSettings = await snapshot()
    const pillUnder = visiblePills(sPillUnderSettings)[0] || sPillUnderSettings.pills[0] || null
    const settingsOverlayZ = settingsOverlay ? settingsOverlay.zNum : null
    M.sections.pillUnderSettings = { selection: pillUnderSelection, pill: pillUnder, overlayZ: settingsOverlayZ, snapshot: slimState(sPillUnderSettings) }
    if (pillUnder) await shot('04-pill-under-settings.png')
    addCheck('settings-open-quote-pill-under-overlay', 'settings',
      !!pillUnder && pillUnder.visible && pillUnder.z === '64' && settingsOverlayZ === 1000 && !!pillUnder.hit && !pillUnder.hit.inPill && pillUnder.hit.inOverlay && Number(pillUnder.z) < settingsOverlayZ,
      { pillExists: true, pillZ: '64', overlayZ: 1000, pillCenterHitsHostOverlay: true, pillZBelowOverlay: true },
      { selectionOk: pillUnderSelection.ok, selectionText: pillUnderSelection.selection, pill: pillUnder ? { visible: pillUnder.visible, z: pillUnder.z, box: pillUnder.box, hit: pillUnder.hit } : null, overlayZ: settingsOverlayZ },
      'Opening the account menu with real pointer events clears the earlier pill (expected: a new selection is made programmatically while settings stay open). The pill is deliberately rendered at z=64 while the host overlay is 1000; hit-testing must hit the host.')
    addCheck('settings-open-dock-covered-not-hittable', 'settings',
      !!dockUnderSettings && !!dockUnderSettings.hitCenter && !dockUnderSettings.hitCenter.inDock && (dockUnderSettings.hitCenter.inOverlay || dockUnderSettings.hitCenter.inDialog) && Number(dockUnderSettings.z) < (settingsOverlayZ || 0),
      { dockCenterHitsHostOverlay: true, dockZBelowOverlay: true },
      { hit: dockUnderSettings ? dockUnderSettings.hitCenter : null, dockZ: dockUnderSettings ? dockUnderSettings.z : null, overlayZ: settingsOverlayZ })

    // keyboard while settings open
    await resetKeyLog()
    await pressCtrlF('settings-ctrl-f')
    await sleep(250)
    const sSetF = await snapshot()
    await pressSlash('settings-slash')
    await sleep(250)
    const sSetSlash = await snapshot()
    const settingsKeyLogBeforeEsc = await readKeyLog()
    addCheck('settings-open-ctrl-f-gated', 'settings',
      sSetF.panels.filter(p => p.visible).length === 0 && sSetF.dialogs.some(d => d.modal === 'true') && !sSetF.panels.some(p => p.searchInput),
      { readerPanels: 0, settingsStillOpen: true },
      { panels: sSetF.panels, dialogs: sSetF.dialogs.map(d => d.text.slice(0, 50)), keyLog: settingsKeyLogBeforeEsc.filter(k => /^f$/i.test(k.key)) })
    addCheck('settings-open-slash-gated', 'settings',
      sSetSlash.panels.filter(p => p.visible).length === 0 && sSetSlash.dialogs.some(d => d.modal === 'true') && !sSetSlash.panels.some(p => p.searchInput),
      { readerPanels: 0, settingsStillOpen: true },
      { panels: sSetSlash.panels, dialogs: sSetSlash.dialogs.map(d => d.text.slice(0, 50)), activeElement: sSetSlash.activeElement, keyLog: settingsKeyLogBeforeEsc.filter(k => k.key === '/') })
    await shot('05-settings-open-with-selection.png')

    await pressEscape('settings-escape')
    await sleep(350)
    let sAfterEsc = await snapshot()
    const closedByFirstEscape = !sAfterEsc.dialogs.some(d => d.modal === 'true')
    if (!closedByFirstEscape) {
      await pressEscape('settings-escape-second')
      await sleep(300)
      sAfterEsc = await snapshot()
    }
    const keyLogAfterEsc = await readKeyLog()
    const settingsClosed = !sAfterEsc.dialogs.some(d => d.modal === 'true') && !sAfterEsc.overlays.some(o => o.hasDialog)
    M.sections.settingsKeyboard = { afterCtrlF: sSetF.panels, afterSlash: sSetSlash.panels, closedByFirstEscape, settingsClosed, keyLog: keyLogAfterEsc }
    addCheck('settings-open-escape-gated-and-closes-host', 'settings',
      settingsClosed && sAfterEsc.panels.filter(p => p.visible).length === 0 && !sAfterEsc.panels.some(p => p.searchInput),
      { readerPanelsOpenedByKeys: 0, hostSettingsClosed: true },
      { closedByFirstEscape, settingsClosed, panels: sAfterEsc.panels, dialogs: sAfterEsc.dialogs.map(d => d.text.slice(0, 50)), keyLog: keyLogAfterEsc.filter(k => k.key === 'Escape') })
    addWarn('settings-escape-first-press-closes-host', 'settings', closedByFirstEscape,
      { firstEscapeClosesSettings: true }, { firstEscapeClosesSettings: closedByFirstEscape, pressesUsed: closedByFirstEscape ? 1 : 2 },
      'Host-owned Escape semantics; only recorded, the reader must never act on Escape while the host overlay is open.')
    await sleep(350)
    const sAfterSettings = await snapshot()
    const afterSettingsDock = alignment(sAfterSettings, PRIMARY_TITLE)
    M.sections.afterSettings = { align: { dockAligned: afterSettingsDock.dockAligned, hit: afterSettingsDock.dock ? afterSettingsDock.dock.hitCenter : null }, snapshot: slimState(sAfterSettings) }
    await shot('06-settings-closed-dock-hittable.png')
    addCheck('settings-close-restores-dock-hittable', 'settings',
      afterSettingsDock.dockAligned && afterSettingsDock.dockCenterHitOwn && sAfterSettings.dialogs.length === 0 && sAfterSettings.overlays.length === 0,
      { dockAligned: true, dockCenterHitsDock: true, dialogs: 0, overlays: 0 },
      { dockAligned: afterSettingsDock.dockAligned, dockHit: afterSettingsDock.dock ? afterSettingsDock.dock.hitCenter : null, dialogs: sAfterSettings.dialogs.length, overlays: sAfterSettings.overlays.length, pills: sAfterSettings.pills.length })
    timeline.push({ step: 'settings-done', atMs: Date.now() - START_MS, closedByFirstEscape })

    /* ── 3. quote flow: prefix, real drag, pill, insert, undo ── */
    stage.current = 'quote-flow'
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
    await sleep(250)
    const clearedForQuote = await clearDraft()
    M.sections.clearedForQuote = clearedForQuote
    const composerCenter = await evalPage(() => { const ce = document.querySelector('[data-composer-input]'); if (!ce) return null; const r = ce.getBoundingClientRect(); return { x: r.left + Math.min(60, Math.max(30, r.width / 4)), y: r.top + r.height / 2, box: { left: r.left, top: r.top, width: r.width, height: r.height } } })
    if (!composerCenter) throw new Error('composer missing before typing prefix')
    await clickAt(composerCenter.x, composerCenter.y, 'focus-composer-for-prefix', { waitMs: 250 })
    await typeText(PREFIX, 'type-prefix')
    await sleep(350)
    const sPrefix = await snapshot()
    addCheck('quote-draft-prefix-typed', 'quote',
      sPrefix.composer.exists && sPrefix.composer.editable && norm(sPrefix.composer.text) === PREFIX && sPrefix.composer.quotes.length === 0,
      { editable: true, text: PREFIX, quotes: 0 },
      { editable: sPrefix.composer.editable, text: sPrefix.composer.text, quotes: sPrefix.composer.quotes.length, activeInComposer: sPrefix.composer.activeInComposer })
    const sPrefixCheck = sPrefix

    const locForward = assertLoc(await locate(PRIMARY_TITLE, 'first'), 'quote-forward')
    if (locForward.expected !== FIRST_SENTENCE) throw new Error('unexpected first sentence from fixture: ' + JSON.stringify(locForward.expected))
    const dragPre = await (async () => {
      await dragReal(locForward.sx, locForward.sy, locForward.ex, locForward.ey, { holdAtEnd: true, label: 'quote-drag-forward' })
      await sleep(280)
      let pre = null
      try {
        pre = await snapshot()
      } finally {
        await releaseDrag(locForward.ex, locForward.ey, 'quote-drag-forward-release')
      }
      await waitPill()
      await sleep(300)
      return pre
    })()
    const sPill = await snapshot()
    const pillForward = visiblePills(sPill)[0] || null
    const liveSelForward = await evalPage(pageSelectionRects)
    const geomLocForward = liveSelForward.ok
      ? { firstRect: liveSelForward.firstRect, lastRect: liveSelForward.lastRect, pane: locForward.pane, vw: locForward.vw, vh: locForward.vh }
      : locForward
    const fwdGeom = pillGeometry(geomLocForward, pillForward)
    M.sections.quoteFlow = {
      sentence: FIRST_SENTENCE, prefix: PREFIX,
      preRelease: { selection: dragPre.selection, pills: dragPre.pills.length, pillVisible: dragPre.pills.filter(p => p.visible).length },
      pill: pillForward, geometry: fwdGeom, liveSelection: liveSelForward, loc: { firstRect: locForward.firstRect, lastRect: locForward.lastRect, pane: locForward.pane, instance: locForward.instance },
      x: { left: round(locForward.sx), top: round(locForward.sy), right: round(locForward.ex), bottom: round(locForward.ey) },
      snapshotBeforeClick: slimState(sPill),
    }
    await shot('07-quote-pill-forward.png')
    addCheck('quote-forward-drag-pre-release-no-pill', 'quote',
      dragPre.pills.filter(p => p.visible).length === 0 && dragPre.pills.length === 0 && norm(dragPre.selection.text) === FIRST_SENTENCE,
      { pillsBeforePointerUp: 0, selectedTextEqualsSentence: true },
      { pills: dragPre.pills.length, pillVisible: dragPre.pills.filter(p => p.visible).length, selectionText: dragPre.selection ? dragPre.selection.text.slice(0, 200) : null, selectionCollapsed: dragPre.selection ? dragPre.selection.collapsed : null })
    addCheck('quote-pill-appears-after-pointerup', 'quote',
      !!pillForward && pillForward.visible && pillForward.tag === 'BUTTON' && pillForward.text === QUOTE_LABEL && pillForward.aria === QUOTE_LABEL && pillForward.title === QUOTE_TITLE && pillForward.z === '64' && pillForward.position === 'fixed' && pillForward.hasIcon && pillForward.instance === locForward.instance && pillForward.hitInside && pillForward.backgroundColor !== 'rgba(0, 0, 0, 0)',
      { visible: true, text: QUOTE_LABEL, aria: QUOTE_LABEL, title: QUOTE_TITLE, z: '64', position: 'fixed', hasIcon: true, hitInside: true, instanceMatchesReader: true },
      pillForward ? { visible: pillForward.visible, tag: pillForward.tag, text: pillForward.text, aria: pillForward.aria, title: pillForward.title, z: pillForward.z, position: pillForward.position, hasIcon: pillForward.hasIcon, instance: pillForward.instance, readerInstance: locForward.instance, hitInside: pillForward.hitInside, hit: pillForward.hit, box: pillForward.box, backgroundColor: pillForward.backgroundColor, color: pillForward.color, borderRadius: pillForward.borderRadius, fontSize: pillForward.fontSize, theme: pillForward.theme } : { pill: null },
      'Pill is the reader-owned paper-toned capsule (opaque panel background, rounded, quote icon, 引用文本 / 引用到对话框) at fixed z-index 64.')
    addCheck('quote-pill-forward-position-below-right', 'quote',
      !!fwdGeom && fwdGeom.insidePane && fwdGeom.insideViewport && Math.abs(fwdGeom.topBelowLast - 8) <= 3.5 && Math.abs(fwdGeom.rightAlignLast) <= 3.5,
      { gapBelowSelection: 8, rightAlignedToSelection: 0, insideReaderPane: true },
      fwdGeom)

    // click pill with real mouse
    if (!pillForward) throw new Error('no pill to click in quote flow')
    await clickAt(pillForward.center.x, pillForward.center.y, 'click-quote-pill-forward', { waitMs: 950 })
    await sleep(250)
    const sQuoted = await snapshot()
    const draftQuoted = await evalPage(pageReadDraft)
    const quotedActual = {
      composer: { editable: sQuoted.composer.editable, text: sQuoted.composer.text.slice(0, 220), prefixKept: String(sQuoted.composer.text || '').trim().startsWith(PREFIX), quotes: sQuoted.composer.quotes.length, previewText: sQuoted.composer.previews[0] ? sQuoted.composer.previews[0].innerText : null, previewTextContent: sQuoted.composer.previews[0] ? sQuoted.composer.previews[0].textContent : null, activeInComposer: sQuoted.composer.activeInComposer, activeTag: sQuoted.activeElement ? sQuoted.activeElement.tag : null },
      pillCount: sQuoted.pills.length, pillVisible: sQuoted.pills.filter(p => p.visible).length,
      selection: sQuoted.selection ? { text: sQuoted.selection.text, collapsed: sQuoted.selection.collapsed } : null,
      toasts: sQuoted.toasts, panels: sQuoted.panels.length, dialogs: sQuoted.dialogs.length,
      draft: { quotes: draftQuoted.quotes ? draftQuoted.quotes.map(q => (q.text || '').slice(0, 120)) : null, text: draftQuoted.draftText ? draftQuoted.draftText.slice(0, 160) : null },
    }
    M.sections.quoteFlow.inserted = { actual: quotedActual, draft: draftQuoted, snapshot: slimState(sQuoted) }
    await shot('08-quote-inserted.png')
    addCheck('quote-click-inserts-one-native-quote-preserving-prefix', 'quote',
      sQuoted.composer.editable === true && sQuoted.composer.quotes.length === 1 && sQuoted.composer.previews.length === 1 && norm(sQuoted.composer.previews[0].textContent) === FIRST_SENTENCE && String(sQuoted.composer.text || '').trim().startsWith(PREFIX) && draftQuoted.ok && Array.isArray(draftQuoted.quotes) && draftQuoted.quotes.length === 1 && norm(draftQuoted.quotes[0].text) === FIRST_SENTENCE,
      { editable: true, quoteNodes: 1, previewEqualsSelection: true, prefixPreserved: true, persistedDraftQuoteEqualsSelection: true },
      { composer: quotedActual.composer, draftQuotes: draftQuoted.quotes ? draftQuoted.quotes.map(q => ({ text: (q.text || '').slice(0, 140), len: (q.text || '').length })) : null, draftOk: draftQuoted.ok })
    addCheck('quote-click-focus-goes-to-composer', 'quote',
      sQuoted.composer.activeInComposer === true && sQuoted.activeElement && sQuoted.activeElement.inComposer === true,
      { activeElementInsideComposerInput: true },
      { composerActiveInComposer: sQuoted.composer.activeInComposer, activeElement: sQuoted.activeElement, composerActiveIsComposer: sQuoted.composer.activeIsComposer })
    addCheck('quote-click-clears-pill-and-selection', 'quote',
      sQuoted.pills.length === 0 && (!sQuoted.selection || sQuoted.selection.collapsed || String(sQuoted.selection.text || '') === ''),
      { pillGone: true, selectionCleared: true },
      { pills: sQuoted.pills.length, selection: sQuoted.selection })
    addCheck('quote-click-no-failure-toast', 'quote',
      sQuoted.toasts.filter(t => t.visible).length === 0 && sQuoted.panels.length === 0 && sQuoted.dialogs.length === 0,
      { failureToast: 0, panels: 0, dialogs: 0 },
      { toasts: sQuoted.toasts, panels: sQuoted.panels.length, dialogs: sQuoted.dialogs.length })
    const draftAfterInsert = draftQuoted

    // Ctrl+Z once
    await pressCtrlZ('undo-quote')
    await sleep(550)
    const sUndone = await snapshot()
    const draftUndone = await evalPage(pageReadDraft)
    M.sections.quoteFlow.undone = { snapshot: slimState(sUndone), draft: draftUndone }
    await shot('09-quote-undone.png')
    addCheck('quote-undo-once-removes-quote-keeps-prefix', 'quote',
      sUndone.composer.quotes.length === 0 && sUndone.composer.previews.length === 0 && norm(sUndone.composer.text) === PREFIX && sUndone.composer.editable === true && sUndone.composer.activeInComposer === true && draftUndone.ok && (draftUndone.quotes || []).length === 0 && sUndone.pills.length === 0 && sUndone.toasts.filter(t => t.visible).length === 0,
      { quoteNodesAfterUndo: 0, prefixStillPresent: true, focusStillInComposer: true, pills: 0, failureToast: 0 },
      { composer: { text: sUndone.composer.text, quotes: sUndone.composer.quotes.length, previews: sUndone.composer.previews.length, activeInComposer: sUndone.composer.activeInComposer, editable: sUndone.composer.editable }, draftQuotes: draftUndone.quotes ? draftUndone.quotes.length : null, pills: sUndone.pills.length, toasts: sUndone.toasts })
    timeline.push({ step: 'quote-flow-done', atMs: Date.now() - START_MS })

    /* ── 4. ownership / negative cases ── */
    stage.current = 'quote-negatives'
    // 4a. backward selection -> pill above, Escape closes pill
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
    await sleep(200)
    const locBack = assertLoc(await locate(PRIMARY_TITLE, 'first'), 'backward')
    await dragReal(locBack.ex, locBack.ey, locBack.sx, locBack.sy, { label: 'quote-drag-backward', steps: 16 })
    await waitPill()
    await sleep(300)
    const sBack = await snapshot()
    const pillBack = visiblePills(sBack)[0] || null
    const liveSelBack = await evalPage(pageSelectionRects)
    const geomLocBack = liveSelBack.ok
      ? { firstRect: liveSelBack.firstRect, lastRect: liveSelBack.lastRect, pane: locBack.pane, vw: locBack.vw, vh: locBack.vh }
      : locBack
    const backGeom = pillGeometry(geomLocBack, pillBack)
    const backDir = sBack.selection ? sBack.selection.direction : null
    M.sections.backward = { direction: backDir, pill: pillBack, geometry: backGeom, liveSelection: liveSelBack }
    await shot('10-quote-pill-backward.png')
    addCheck('quote-backward-selection-pill-above-left', 'ownership',
      !!pillBack && pillBack.visible && backGeom && backGeom.insidePane && backGeom.insideViewport && Math.abs(backGeom.topAboveFirst - 8) <= 3.5 && Math.abs(backGeom.leftAlignFirst) <= 3.5 && (backDir === 'backward' || backDir === null),
      { direction: 'backward', gapAboveSelection: 8, leftAlignedToSelection: 0, insideReaderPane: true },
      { direction: backDir, geometry: backGeom, pill: pillBack ? { box: pillBack.box, hitInside: pillBack.hitInside } : null })
    await pressEscape('escape-closes-pill')
    await sleep(300)
    const sEscPill = await snapshot()
    M.sections.escapePill = slimState(sEscPill)
    addCheck('escape-closes-quote-pill', 'ownership',
      sEscPill.pills.filter(p => p.visible).length === 0 && sEscPill.panels.filter(p => p.visible).length === 0 && sEscPill.dialogs.length === 0 && sEscPill.composer.quotes.length === 0,
      { pillGone: true, readerPanels: 0, quotes: 0 },
      { pills: sEscPill.pills.length, panels: sEscPill.panels.length, dialogs: sEscPill.dialogs.length, selection: sEscPill.selection ? { text: sEscPill.selection.text.slice(0, 60), collapsed: sEscPill.selection.collapsed } : null })

    // 4b. outside click closes pill
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
    await sleep(200)
    const locOutside = assertLoc(await locate(PRIMARY_TITLE, 'first'), 'outside-click')
    await dragReal(locOutside.sx, locOutside.sy, locOutside.ex, locOutside.ey, { label: 'quote-drag-outside' })
    await waitPill()
    await sleep(250)
    const sPillOutside = await snapshot()
    const titleHit = await evalPage(pageFindReaderTitle, PRIMARY_TITLE)
    if (!titleHit.ok) throw new Error('reader title not found: ' + JSON.stringify(titleHit))
    await clickAt(titleHit.x, titleHit.y, 'click-reader-title-outside', { waitMs: 550 })
    await sleep(250)
    const sAfterOutside = await snapshot()
    M.sections.outsideClick = { pillBefore: visiblePills(sPillOutside).length, click: { x: round(titleHit.x), y: round(titleHit.y), hitTag: titleHit.hitTag, hitCls: titleHit.hitCls, insideReader: titleHit.hitInsideReader }, after: slimState(sAfterOutside) }
    addCheck('outside-click-closes-quote-pill', 'ownership',
      visiblePills(sPillOutside).length === 1 && sAfterOutside.pills.filter(p => p.visible).length === 0 && sAfterOutside.panels.filter(p => p.visible).length === 0 && sAfterOutside.composer.quotes.length === 0,
      { pillBeforeClick: 1, pillAfterOutsideClick: 0 },
      { pillBeforeClick: visiblePills(sPillOutside).length, pillAfter: sAfterOutside.pills.length, click: M.sections.outsideClick.click, selection: sAfterOutside.selection ? { text: sAfterOutside.selection.text.slice(0, 60), collapsed: sAfterOutside.selection.collapsed } : null })

    // 4c. scroll closes pill
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
    await sleep(200)
    const locScroll = assertLoc(await locate(PRIMARY_TITLE, 'first'), 'scroll')
    await dragReal(locScroll.sx, locScroll.sy, locScroll.ex, locScroll.ey, { label: 'quote-drag-scroll' })
    await waitPill()
    await sleep(250)
    const sBeforeScroll = await snapshot()
    const scrollBefore = (sBeforeScroll.readers.find(r => r.title === PRIMARY_TITLE && r.visible) || {}).scrollTop ?? 0
    const scBox = locScroll.pane
    await wheelAt(round(scBox.left + scBox.width / 2), round(scBox.top + scBox.height / 2), 220, 'wheel-reader')
    await sleep(650)
    let sAfterScroll = await snapshot()
    const wheelScrollTop = (sAfterScroll.readers.find(r => r.title === PRIMARY_TITLE && r.visible) || {}).scrollTop ?? 0
    let scrollMode = 'cdp-mouseWheel'
    if (wheelScrollTop <= scrollBefore) {
      await evalPage(() => { const r = [...document.querySelectorAll('[data-v2-reader]')].find(x => ((x.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc'); const sc = r ? r.closest('[data-textpreview-body]') : null; if (sc) sc.scrollTop = sc.scrollTop + 240; return sc ? sc.scrollTop : null })
      instrument('js-scroll-fallback', { reason: 'CDP mouseWheel did not move the scroller (headless quirk)' })
      scrollMode = 'js-fallback'
      await sleep(550)
      sAfterScroll = await snapshot()
    }
    const scrollAfter = (sAfterScroll.readers.find(r => r.title === PRIMARY_TITLE && r.visible) || {}).scrollTop ?? 0
    M.sections.scroll = { pillBefore: visiblePills(sBeforeScroll).length, scrollBefore, wheelScrollTop, scrollAfter, scrollMode, after: slimState(sAfterScroll) }
    await shot('11-after-scroll.png')
    addCheck('scroll-closes-quote-pill', 'ownership',
      visiblePills(sBeforeScroll).length === 1 && sAfterScroll.pills.filter(p => p.visible).length === 0 && scrollAfter > scrollBefore,
      { pillBeforeScroll: 1, pillAfterScroll: 0, scrolled: true },
      { pillBeforeScroll: visiblePills(sBeforeScroll).length, pillsAfter: sAfterScroll.pills.length, scrollBefore, scrollAfter, scrollMode })
    await evalPage(pageResetScrollTop)
    await sleep(650)

    // 4d. search input + panel selections never show a pill
    await clickDockButton(PRIMARY_TITLE, 'search', { waitMs: 0 })
    const searchOpen = await waitFor(() => !!document.querySelector('[data-v2-panel="search"] .v2-search-input'), [], { timeoutMs: 5000, label: 'search-panel-open' })
    if (!searchOpen.ok) throw new Error('search panel did not open')
    await sleep(450)
    const sSearch = await snapshot()
    const searchPanel = sSearch.panels.find(p => p.type === 'search') || null
    if (!searchPanel || !searchPanel.searchInput) throw new Error('search panel/input missing')
    const inputBox = searchPanel.searchInput.box
    await clickAt(inputBox.left + inputBox.width * 0.6, inputBox.top + inputBox.height / 2, 'focus-search-input', { waitMs: 220 })
    await typeText('consensus', 'type-search-query')
    await sleep(400)
    const sSearchTyped = await snapshot()
    const inputAfterType = (sSearchTyped.panels.find(p => p.type === 'search') || {}).searchInput || null
    await dragReal(inputBox.left + 10, inputBox.top + inputBox.height / 2, inputBox.left + Math.min(76, inputBox.width - 12), inputBox.top + inputBox.height / 2, { steps: 10, label: 'drag-inside-search-input' })
    await sleep(500)
    const sInputDrag = await snapshot()
    const inputDrag = (sInputDrag.panels.find(p => p.type === 'search') || {}).searchInput || null
    const inputDragActual = {
      value: inputDrag ? inputDrag.value : null, selectionStart: inputDrag ? inputDrag.selectionStart : null, selectionEnd: inputDrag ? inputDrag.selectionEnd : null, selectedText: inputDrag ? inputDrag.selectedText : null,
      windowSelection: sInputDrag.selection ? sInputDrag.selection.text.slice(0, 60) : null, pills: sInputDrag.pills.length, pillsVisible: sInputDrag.pills.filter(p => p.visible).length,
    }
    await shot('12-search-input-selection.png')
    addCheck('search-input-selection-no-pill', 'ownership',
      !!inputDrag && inputDrag.selectionEnd > inputDrag.selectionStart && inputDrag.selectedText.length > 0 && inputDragActual.pills === 0 && sInputDrag.composer.quotes.length === 0,
      { selectionInsideSearchInput: true, pills: 0 },
      inputDragActual,
      'Real mouse drag inside the search input selected text in the input element; no quote pill may appear.')
    // select all in input as well
    await evalPage(() => { const i = document.querySelector('.v2-search-input'); if (!i) return false; i.focus(); i.select(); return true })
    instrument('search-input-select-all', { purpose: 'select entire input value' })
    await sleep(450)
    const sInputAll = await snapshot()
    const inputAll = (sInputAll.panels.find(p => p.type === 'search') || {}).searchInput || null
    addCheck('search-input-select-all-no-pill', 'ownership',
      !!inputAll && inputAll.selectionStart === 0 && inputAll.selectionEnd === (inputAll.value || '').length && (inputAll.value || '').length > 0 && sInputAll.pills.length === 0,
      { inputFullySelected: true, pills: 0 },
      { input: inputAll, pills: sInputAll.pills.length })
    // programmatic selection of panel title
    const panelTitleSel = await evalPage(pageSelectPanelTitle)
    instrument('panel-title-selection', panelTitleSel)
    await sleep(550)
    const sPanelSel = await snapshot()
    M.sections.searchPanel = { typed: inputAfterType, inputDrag: inputDragActual, inputAll, panelSelection: panelTitleSel, snapshot: slimState(sPanelSel) }
    await shot('13-panel-title-selection.png')
    addCheck('panel-text-selection-no-pill', 'ownership',
      !!panelTitleSel.ok && String(panelTitleSel.text || '').trim().length > 0 && sPanelSel.pills.length === 0 && norm(sPanelSel.selection ? sPanelSel.selection.text : '') === norm(panelTitleSel.text),
      { selectedPanelText: true, pills: 0 },
      { selection: panelTitleSel, snapshotSelection: sPanelSel.selection ? { text: sPanelSel.selection.text.slice(0, 60), collapsed: sPanelSel.selection.collapsed } : null, pills: sPanelSel.pills.length })
    await pressEscape('close-search-panel')
    await sleep(400)
    const sSearchClosed = await snapshot()
    if (sSearchClosed.panels.filter(p => p.visible).length > 0) throw new Error('search panel did not close via Escape before copy test')
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })

    // 4e. code Copy label / language label selections never show a pill
    const scrolledCode = await evalPage(pageScrollToFirstCode)
    instrument('scroll-to-first-code-block', scrolledCode)
    const copyReady = await waitFor(() => {
      const r = [...document.querySelectorAll('[data-v2-reader]')].find(x => ((x.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc')
      const c = r ? r.querySelector('pre.v2-code .v2-copy') : null
      if (!c) return false
      const b = c.getBoundingClientRect()
      return b.width > 0 && b.height > 0
    }, [], { timeoutMs: 5000, label: 'code-copy-hydrated' })
    if (!copyReady.ok) throw new Error('code Copy button did not hydrate: ' + JSON.stringify(scrolledCode))
    await sleep(350)
    const codeBoxes = await evalPage(() => {
      const r = [...document.querySelectorAll('[data-v2-reader]')].find(x => ((x.querySelector('.v2-title')?.innerText) || '').trim() === 'long-doc')
      const pre = r ? r.querySelector('pre.v2-code') : null
      const copy = pre ? pre.querySelector('.v2-copy') : null
      const lang = pre ? pre.querySelector('.v2-code-lang') : null
      const box = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height, right: b.right, bottom: b.bottom } }
      return { pre: box(pre), copy: box(copy), lang: box(lang), copyText: copy ? (copy.innerText || '').trim() : null, langText: lang ? (lang.innerText || '').trim() : null }
    })
    // real drag across the Copy label (user-select is none in product CSS -> nothing selectable)
    await dragReal(codeBoxes.copy.left + 8, codeBoxes.copy.top + codeBoxes.copy.height / 2, codeBoxes.copy.right - 8, codeBoxes.copy.top + codeBoxes.copy.height / 2, { steps: 8, label: 'drag-across-copy-label' })
    await sleep(350)
    const sCopyDrag = await snapshot()
    const copyDragActual = { selection: sCopyDrag.selection ? { text: sCopyDrag.selection.text.slice(0, 60), collapsed: sCopyDrag.selection.collapsed } : null, pills: sCopyDrag.pills.length, copyBox: codeBoxes.copy, langBox: codeBoxes.lang }
    // force user-select:text on the labels to prove the reader's ownership guard rejects them even when selectable
    const copyForce = await evalPage(pageForceSelectCodeLabel, 'copy')
    instrument('force-user-select-text-on-copy-label', copyForce)
    await sleep(600)
    const sCopyForce = await snapshot()
    await shot('14-copy-label-selection.png')
    const copyForceActual = { forced: copyForce, pills: sCopyForce.pills.length, pillsVisible: sCopyForce.pills.filter(p => p.visible).length, selection: sCopyForce.selection ? { text: sCopyForce.selection.text.slice(0, 80), collapsed: sCopyForce.selection.collapsed, rangeCount: sCopyForce.selection.rangeCount } : null, windowSelection: await ev(`getSelection().toString()`) }
    const langForce = await evalPage(pageForceSelectCodeLabel, 'lang')
    instrument('force-user-select-text-on-code-lang-label', langForce)
    await sleep(600)
    const sLangForce = await snapshot()
    const langForceActual = { forced: langForce, pills: sLangForce.pills.length, pillsVisible: sLangForce.pills.filter(p => p.visible).length, selection: sLangForce.selection ? { text: sLangForce.selection.text.slice(0, 80), collapsed: sLangForce.selection.collapsed, rangeCount: sLangForce.selection.rangeCount } : null, windowSelection: await ev(`getSelection().toString()`) }
    await evalPage(pageRestoreCodeStyles)
    instrument('restore-code-label-user-select-and-clear-selection', { ok: true })
    await sleep(350)
    M.sections.codeCopy = { boxes: codeBoxes, realDrag: copyDragActual, forcedCopy: copyForceActual, forcedLang: langForceActual }
    addCheck('code-copy-label-selection-no-pill', 'ownership',
      copyDragActual.pills === 0 && String(copyForceActual.selection ? copyForceActual.selection.text : '').trim().length > 0 && /cop(?:y|ied)/i.test(String(copyForceActual.selection ? copyForceActual.selection.text : '') + ' ' + String(copyForceActual.forced && copyForceActual.forced.sel || copyForceActual.windowSelection || '')) && String(copyForceActual.forced && copyForceActual.forced.elCls || '').includes('v2-copy') && copyForceActual.pills === 0,
      { realDragPills: 0, forcedSelectionOnCopyLabel: true, pillsWithForcedCopySelection: 0 },
      { realDrag: { selection: copyDragActual.selection, pills: copyDragActual.pills }, forcedCopy: { selection: copyForceActual.selection, windowSelection: copyForceActual.windowSelection, pills: copyForceActual.pills, forcedSel: copyForceActual.forced && copyForceActual.forced.sel, elCls: copyForceActual.forced && copyForceActual.forced.elCls } },
      'Product CSS sets user-select:none on .v2-copy; a real drag selects nothing (and activates Copy, label becomes "Copied"). The test then forces user-select:text and makes a real non-empty selection on the Copy label to exercise the reader guard (startEl.closest("button, .v2-copy, .v2-code-lang") -> no pill).')
    addCheck('code-lang-label-selection-no-pill', 'ownership',
      String(langForceActual.selection ? langForceActual.selection.text : '').trim().length > 0 && langForceActual.pills === 0 && /typescript/i.test(String(langForceActual.selection ? langForceActual.selection.text : '') + ' ' + String(langForceActual.forced && langForceActual.forced.sel || langForceActual.windowSelection || '')),
      { forcedSelectionOnCodeLangLabel: true, pillsWithForcedLangSelection: 0 },
      { forcedLang: { selection: langForceActual.selection, windowSelection: langForceActual.windowSelection, pills: langForceActual.pills, forcedSel: langForceActual.forced && langForceActual.forced.sel } })
    await evalPage(pageResetScrollTop)
    await sleep(750)
    const sBackTop = await snapshot()
    if (sBackTop.pills.length) await waitPillGone(1500)
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })

    /* ── 5. multi-paragraph quote (rebuilt extraction keeps paragraph breaks) ── */
    stage.current = 'quote-multi-paragraph'
    await sleep(250)
    const locPair = await evalPage(pageLocatePair, PRIMARY_TITLE, 80)
    instrument('programmatic-multi-paragraph-selection', { firstParagraphChars: locPair.firstText ? locPair.firstText.length : null, secondSliceChars: locPair.secondSlice ? locPair.secondSlice.length : null, rawLen: locPair.rawLen })
    if (!locPair.ok) throw new Error('multi-paragraph selection failed: ' + JSON.stringify(locPair))
    await sleep(800)
    const sPairPill = await snapshot()
    const pillPair = visiblePills(sPairPill)[0] || null
    await shot('15-multi-paragraph-pill.png')
    addCheck('multi-paragraph-selection-shows-pill', 'quote',
      !!pillPair && pillPair.visible && pillPair.hitInside && pillPair.z === '64' && pillPair.instance === locPair.instance,
      { pillVisible: true, hitInside: true, z: '64', instanceMatchesReader: true },
      pillPair ? { visible: pillPair.visible, hitInside: pillPair.hitInside, z: pillPair.z, instance: pillPair.instance, readerInstance: locPair.instance, box: pillPair.box, inPane: pillPair.box.left >= locPair.pane.left - 1.5 && pillPair.box.right <= locPair.pane.right + 1.5 } : { pill: null, selection: sPairPill.selection ? sPairPill.selection.text.slice(0, 80) : null })
    if (!pillPair) throw new Error('multi-paragraph pill missing')
    await clickAt(pillPair.center.x, pillPair.center.y, 'click-quote-pill-multi', { waitMs: 1000 })
    await sleep(350)
    const sMultiQuoted = await snapshot()
    await waitFor(() => { try { const key = Object.keys(localStorage).find(k => k.startsWith('dsh.conversation.session-')); if (!key) return false; const j = JSON.parse(localStorage.getItem(key)); return !!(j && j.draft && Array.isArray(j.draft.quotes) && j.draft.quotes.length >= 1) } catch (_) { return false } }, [], { timeoutMs: 2500, label: 'draft-persisted-multi-quote' })
    const draftMulti = await evalPage(pageReadDraft)
    const previewTC = sMultiQuoted.composer.previews[0] ? sMultiQuoted.composer.previews[0].textContent : ''
    const quoteTC = sMultiQuoted.composer.quotes[0] ? sMultiQuoted.composer.quotes[0].textContent : ''
    const draftQuoteText = draftMulti.quotes && draftMulti.quotes[0] ? String(draftMulti.quotes[0].text || '') : ''
    const multiActual = {
      expectedLen: locPair.expectedQuoteText.length,
      previewTextContentLen: previewTC.length, previewHasBlankLine: previewTC.includes('\n\n'), previewEqualsExpected: previewTC === locPair.expectedQuoteText,
      previewHead: JSON.stringify(previewTC.slice(0, 80)), previewAroundBreak: JSON.stringify(previewTC.slice(Math.max(0, previewTC.indexOf('early.') - 12), previewTC.indexOf('early.') + 24)),
      previewTail: JSON.stringify(previewTC.slice(-110)),
      quoteTextContentHasBlankLine: quoteTC.includes('\n\n'),
      draftQuoteLen: draftQuoteText.length, draftHasBlankLine: draftQuoteText.includes('\n\n'),
      draftHead: JSON.stringify(draftQuoteText.slice(0, 80)), draftTail: JSON.stringify(draftQuoteText.slice(-110)),
      composer: { editable: sMultiQuoted.composer.editable, prefixKept: String(sMultiQuoted.composer.text || '').trim().includes(PREFIX), quotes: sMultiQuoted.composer.quotes.length, activeInComposer: sMultiQuoted.composer.activeInComposer, text: sMultiQuoted.composer.text.slice(0, 120) },
      pills: sMultiQuoted.pills.length, toasts: sMultiQuoted.toasts.filter(t => t.visible).length,
      secondSlice: JSON.stringify(locPair.secondSlice),
    }
    M.sections.multiParagraph = { loc: { rawLen: locPair.rawLen, firstTextLen: locPair.firstText.length, secondSliceLen: locPair.secondSlice.length, expectedLen: locPair.expectedQuoteText.length }, pill: pillPair, inserted: multiActual, draft: draftMulti, snapshot: slimState(sMultiQuoted) }
    await shot('16-multi-paragraph-quoted.png')
    addCheck('multi-paragraph-quote-preserves-paragraph-breaks', 'quote',
      sMultiQuoted.composer.quotes.length === 1 && previewTC.includes('\n\n') && quoteTC.includes('\n\n') && draftMulti.ok && draftQuoteText.includes('\n\n') && previewTC.includes(locPair.secondSlice.slice(-40)) && draftQuoteText.includes(locPair.secondSlice.slice(-40)) && previewTC.length > 900 && String(sMultiQuoted.composer.text || '').trim().includes(PREFIX) && sMultiQuoted.composer.activeInComposer === true,
      { quoteNodes: 1, previewHasParagraphBreak: true, quoteNodeTextHasParagraphBreak: true, persistedDraftHasParagraphBreak: true, previewContainsSecondParagraphText: true, prefixPreserved: true, focusInComposer: true },
      { previewTC: { len: multiActual.previewTextContentLen, hasBlankLine: multiActual.previewHasBlankLine, equalsExpected: multiActual.previewEqualsExpected, aroundBreak: multiActual.previewAroundBreak, tail: multiActual.previewTail }, quoteTC: { hasBlankLine: multiActual.quoteTextContentHasBlankLine }, draftQuote: { len: multiActual.draftQuoteLen, hasBlankLine: multiActual.draftHasBlankLine, tail: multiActual.draftTail }, expectedLen: multiActual.expectedLen, composer: multiActual.composer, pills: multiActual.pills, toasts: multiActual.toasts },
      'Reader was rebuilt to read each touched top-level .v2-block and join them with "\\n\\n". The host preview innerText collapses whitespace, so assertions use textContent for the quote node and preview and the persisted draft.quotes[0].text.')
    await pressCtrlZ('undo-multi-quote')
    await sleep(650)
    const sMultiUndone = await snapshot()
    const draftMultiUndone = await evalPage(pageReadDraft)
    await shot('17-multi-paragraph-undone.png')
    addCheck('multi-paragraph-undo-once', 'quote',
      sMultiUndone.composer.quotes.length === 0 && norm(sMultiUndone.composer.text) === PREFIX && sMultiUndone.composer.editable === true && sMultiUndone.composer.activeInComposer === true && (draftMultiUndone.quotes || []).length === 0 && sMultiUndone.pills.length === 0 && sMultiUndone.toasts.filter(t => t.visible).length === 0,
      { quotes: 0, prefixPreserved: true, focusInComposer: true, draftQuotes: 0 },
      { composer: { text: sMultiUndone.composer.text, quotes: sMultiUndone.composer.quotes.length, activeInComposer: sMultiUndone.composer.activeInComposer }, draftQuotes: draftMultiUndone.quotes ? draftMultiUndone.quotes.length : null, pills: sMultiUndone.pills.length })
    timeline.push({ step: 'multi-paragraph-done', atMs: Date.now() - START_MS, rawLen: locPair.rawLen, previewLen: previewTC.length, previewHasBlankLine: multiActual.previewHasBlankLine })

    /* ── 6. failure toast via injected host refusal, then retry ── */
    stage.current = 'quote-failure-toast'
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
    await sleep(200)
    const patched = await evalPage(pagePatchInsertQuote, 'patch')
    instrument('patch-inputActions.insertQuote-to-return-false', patched)
    if (!patched.ok || !patched.patched) throw new Error('could not patch insertQuote for failure simulation: ' + JSON.stringify(patched))
    const locFail = assertLoc(await locate(PRIMARY_TITLE, 'second'), 'failure')
    if (locFail.expected !== SECOND_PARAGRAPH_SENTENCE) throw new Error('unexpected second-paragraph sentence: ' + JSON.stringify(locFail.expected))
    await dragReal(locFail.sx, locFail.sy, locFail.ex, locFail.ey, { label: 'quote-drag-failure' })
    await waitPill()
    await sleep(250)
    const sFailPill = await snapshot()
    const pillFail = visiblePills(sFailPill)[0] || null
    if (!pillFail) throw new Error('no pill for failure test')
    await clickAt(pillFail.center.x, pillFail.center.y, 'click-quote-pill-failure', { waitMs: 450 })
    await sleep(200)
    const sFailed = await snapshot()
    const failToast = sFailed.toasts.find(t => t.visible && t.text === QUOTE_FAILED) || null
    const failedSelText = sFailed.selection ? sFailed.selection.text : ''
    M.sections.failure = { patched, sentence: SECOND_PARAGRAPH_SENTENCE, pill: pillFail, afterClick: { toasts: sFailed.toasts, selection: sFailed.selection, composer: { editable: sFailed.composer.editable, text: sFailed.composer.text, quotes: sFailed.composer.quotes.length }, pills: sFailed.pills.length, activeInComposer: sFailed.composer.activeInComposer }, snapshot: slimState(sFailed) }
    await shot('18-quote-failure-toast.png')
    addCheck('quote-failure-shows-toast-keeps-selection-no-quote', 'quote',
      !!failToast && !!failToast.visible && sFailed.composer.quotes.length === 0 && sFailed.composer.editable === true && norm(failedSelText) === SECOND_PARAGRAPH_SENTENCE && String(sFailed.composer.text || '').trim().includes(PREFIX) && sFailed.toasts.filter(t => t.visible && t.text === QUOTE_FAILED).length === 1,
      { toastText: QUOTE_FAILED, quoteNodes: 0, selectionRetained: true, prefixRetained: true, editable: true },
      { toast: failToast, toasts: sFailed.toasts, selection: sFailed.selection ? { text: sFailed.selection.text.slice(0, 120), collapsed: sFailed.selection.collapsed } : null, composerEditable: sFailed.composer.editable, quoteNodes: sFailed.composer.quotes.length, composerText: sFailed.composer.text.slice(0, 120), pills: sFailed.pills.length },
      'Host refusal simulated by temporarily replacing the live inputActions.insertQuote with a false-returning stub; restored immediately after this step.')
    // wait for toast auto-dismiss
    const toastGone = await waitFor(() => [...document.querySelectorAll('.v2-toast')].every(t => { const b = t.getBoundingClientRect(); return !(b.width > 0 && b.height > 0) }), [], { timeoutMs: 4500, intervalMs: 150, label: 'failure-toast-auto-dismiss' })
    const restored = await evalPage(pagePatchInsertQuote, 'restore')
    instrument('restore-inputActions.insertQuote', restored)
    if (!restored.ok || !restored.restored) throw new Error('could not restore insertQuote: ' + JSON.stringify(restored))
    await sleep(200)
    const sRetryBefore = await snapshot()
    let pillRetry = visiblePills(sRetryBefore)[0] || null
    if (!pillRetry || norm(sRetryBefore.selection ? sRetryBefore.selection.text : '') !== SECOND_PARAGRAPH_SENTENCE) {
      instrument('redrag-after-failure', { reason: 'pill/selection no longer present after toast dismissal', hadPill: !!pillRetry })
      const locRetry = assertLoc(await locate(PRIMARY_TITLE, 'second'), 'failure-retry')
      await dragReal(locRetry.sx, locRetry.sy, locRetry.ex, locRetry.ey, { label: 'quote-drag-failure-retry' })
      await waitPill()
      await sleep(250)
      const sRetry = await snapshot()
      pillRetry = visiblePills(sRetry)[0] || null
    }
    if (!pillRetry) throw new Error('no pill for failure retry')
    await clickAt(pillRetry.center.x, pillRetry.center.y, 'click-quote-pill-retry', { waitMs: 1000 })
    await sleep(300)
    const sRetryDone = await snapshot()
    const retryToastVisible = sRetryDone.toasts.filter(t => t.visible).length
    M.sections.failure.retry = { toastGone: toastGone.ok, restored, toastGoneWaitedMs: toastGone.waitedMs, pillsBeforeRetry: pillRetry ? 1 : 0, after: slimState(sRetryDone) }
    await shot('19-quote-failure-retry-success.png')
    addCheck('quote-failure-retry-succeeds-after-host-restored', 'quote',
      sRetryDone.composer.quotes.length === 1 && norm(sRetryDone.composer.previews[0] ? sRetryDone.composer.previews[0].textContent : '') === SECOND_PARAGRAPH_SENTENCE && String(sRetryDone.composer.text || '').trim().includes(PREFIX) && sRetryDone.composer.activeInComposer === true && sRetryDone.pills.length === 0 && retryToastVisible === 0 && toastGone.ok && restored.restored === true,
      { quoteNodes: 1, previewEqualsSecondParagraphSentence: true, prefixPreserved: true, focusInComposer: true, pillGone: true, failureToastGone: true, insertQuoteRestored: true },
      { composer: { editable: sRetryDone.composer.editable, text: sRetryDone.composer.text.slice(0, 220), quotes: sRetryDone.composer.quotes.length, preview: sRetryDone.composer.previews[0] ? sRetryDone.composer.previews[0].innerText : null, activeInComposer: sRetryDone.composer.activeInComposer }, pills: sRetryDone.pills.length, toasts: sRetryDone.toasts, toastGone: toastGone.ok, restored })
    await pressCtrlZ('undo-retry-quote')
    await sleep(650)
    const sRetryUndone = await snapshot()
    M.sections.failure.undone = slimState(sRetryUndone)
    addCheck('quote-failure-retry-undo-once', 'quote',
      sRetryUndone.composer.quotes.length === 0 && norm(sRetryUndone.composer.text) === PREFIX && sRetryUndone.composer.activeInComposer === true,
      { quotes: 0, prefixPreserved: true, focusInComposer: true },
      { composer: { text: sRetryUndone.composer.text, quotes: sRetryUndone.composer.quotes.length, activeInComposer: sRetryUndone.composer.activeInComposer } })
    timeline.push({ step: 'failure-toast-done', atMs: Date.now() - START_MS })

    /* ── optional viewport resize: pill clears + dock realigns ── */
    stage.current = 'resize-optional'
    try {
      await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
      const locResize = assertLoc(await locate(PRIMARY_TITLE, 'first'), 'resize')
      await dragReal(locResize.sx, locResize.sy, locResize.ex, locResize.ey, { label: 'quote-drag-before-resize' })
      await waitPill()
      await sleep(250)
      const sBeforeResize = await snapshot()
      const pillBeforeResize = visiblePills(sBeforeResize).length
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: initialViewport.width + 50, height: initialViewport.height + 40, deviceScaleFactor: 1, mobile: false })
      instrument('emulation-set-device-metrics', { width: initialViewport.width + 50, height: initialViewport.height + 40 })
      await sleep(1100)
      const sResized = await snapshot()
      const pillAfterResize = sResized.pills.filter(p => p.visible).length
      const alignResized = alignment(sResized, PRIMARY_TITLE)
      await cdp.send('Emulation.clearDeviceMetricsOverride')
      instrument('emulation-clear-device-metrics', {})
      await sleep(1000)
      const sResizeBack = await snapshot()
      const alignBack = alignment(sResizeBack, PRIMARY_TITLE)
      M.sections.resize = { pillBeforeResize, pillAfterResize, viewportResized: sResized.viewport, alignResized: { dockDelta: alignResized.dockDelta, dockAligned: alignResized.dockAligned }, viewportBack: sResizeBack.viewport, alignBack: { dockDelta: alignBack.dockDelta, dockAligned: alignBack.dockAligned }, pillsAfterBack: sResizeBack.pills.filter(p => p.visible).length }
      addWarn('resize-clears-pill-and-realigns-dock', 'ownership',
        pillBeforeResize === 1 && pillAfterResize === 0 && alignResized.dockAligned && alignBack.dockAligned && sResizeBack.pills.filter(p => p.visible).length === 0,
        { pillBefore: 1, pillAfterResize: 0, dockRealignedOnResize: true, dockRealignedBack: true },
        M.sections.resize,
        'Extra, beyond the numbered checklist: verifies the geometry observer realigns chrome on a viewport resize and clears the pill. Recorded as a warning if the headless browser does not cooperate.')
    } catch (error) {
      M.sections.resize = { error: String(error?.message || error) }
      addWarn('resize-clears-pill-and-realigns-dock', 'ownership', false, { completed: true }, { error: String(error?.message || error) })
      try { await cdp.send('Emulation.clearDeviceMetricsOverride') } catch {}
      await sleep(600)
      await evalPage(pageResetScrollTop)
    }
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
    await sleep(250)

    /* ── 7. dual-pane pill ownership ── */
    stage.current = 'dual-pane'
    await evalPage(pageResetScrollTop)
    await sleep(450)
    const sPreDual = await snapshot()
    if (!String(sPreDual.composer.text || '').trim().includes(PREFIX)) {
      addCheck('draft-prefix-survived-single-pane-flow', 'quote', false, { prefixStillPresent: true }, { composerText: sPreDual.composer.text.slice(0, 160) })
    } else {
      addCheck('draft-prefix-survived-single-pane-flow', 'quote', true, { prefixStillPresent: true }, { composerText: sPreDual.composer.text.slice(0, 160) })
    }
    await clickButtonByLabel('全屏', { waitMs: 0 })
    await sleep(1150)
    const sFull = await snapshot()
    let fullMode = sFull.sidebar.mode === 'fullscreen'
    if (!fullMode) {
      const b = await findButton('全屏')
      if (b.ok) { await clickAt(b.x, b.y, 'dual-fullscreen-retry', { waitMs: 500 }); await sleep(800) }
    }
    await clickButtonByLabel('分栏', { waitMs: 0 })
    await sleep(1300)
    let sSplit = await snapshot()
    if (shownPanes(sSplit).length < 2) {
      // one retry if the first click only focused a pane
      const b = await findButton('分栏')
      if (b.ok) { await clickAt(b.x, b.y, 'dual-split-retry', { waitMs: 500 }); await sleep(1100) }
      sSplit = await snapshot()
    }
    const rightOpen = await openDocInPane(1, DUAL_RIGHT_DOC)
    M.sections.dualBuild = { fullMode, splitPanes: shownPanes(sSplit).map(p => p.id), openRight: rightOpen }
    if (!rightOpen.ok) throw new Error('could not open ' + DUAL_RIGHT_DOC + ' in right pane: ' + JSON.stringify(rightOpen))
    await waitFor(() => {
      const rs = [...document.querySelectorAll('[data-v2-reader]')].filter(r => r.getClientRects().length > 0)
      return rs.length === 2 && rs.every(r => r.querySelectorAll('.v2-block').length > 0)
    }, [], { timeoutMs: 20000, intervalMs: 200, label: 'dual-readers-loaded' })
    await sleep(1350)
    const sDual = await snapshot()
    const dualTitles = sDual.readers.filter(r => r.visible).map(r => r.title).sort()
    const leftReader = sDual.readers.find(r => r.title === PRIMARY_TITLE && r.visible) || null
    const rightReader = sDual.readers.find(r => r.title === SECOND_TITLE && r.visible) || null
    const leftAlign = alignment(sDual, PRIMARY_TITLE)
    const rightAlign = alignment(sDual, SECOND_TITLE)
    await shot('20-dual-pane-loaded.png')
    addCheck('dual-pane-built-with-two-readers', 'dual-pane',
      fullMode && sDual.sidebar.mode === 'fullscreen' && shownPanes(sDual).length === 2 && dualTitles.length === 2 && dualTitles[0] === 'long-annotated' && dualTitles[1] === 'long-doc' && !!leftReader && !!rightReader && leftReader.blocks > 0 && rightReader.blocks > 0 && sDual.docks.filter(d => d.visible).length === 2,
      { mode: 'fullscreen', panes: 2, readerTitles: ['long-annotated', 'long-doc'], visibleDocks: 2 },
      { fullMode, mode: sDual.sidebar.mode, panes: shownPanes(sDual).map(p => ({ id: p.id, box: p.box })), readers: sDual.readers.map(r => ({ title: r.title, instance: r.instance, visible: r.visible, blocks: r.blocks, paneId: r.paneId, box: r.scrollerBox })), docks: sDual.docks.map(d => ({ title: d.title, visible: d.visible, box: d.box })) })
    addCheck('dual-readers-have-distinct-instances', 'dual-pane',
      !!leftReader && !!rightReader && !!leftReader.instance && !!rightReader.instance && leftReader.instance !== rightReader.instance,
      { leftInstanceDiffersFromRight: true },
      { left: leftReader ? leftReader.instance : null, right: rightReader ? rightReader.instance : null })
    addCheck('dual-docks-aligned-to-own-panes', 'dual-pane',
      leftAlign.dockAligned && rightAlign.dockAligned && leftAlign.progressAligned && rightAlign.progressAligned && leftAlign.dockCenterHitOwn && rightAlign.dockCenterHitOwn,
      { leftDockAligned: true, rightDockAligned: true, leftDockCenterHitsLeftDock: true, rightDockCenterHitsRightDock: true },
      { left: { dockDelta: leftAlign.dockDelta, progressDelta: leftAlign.progressDelta, hit: leftAlign.dock ? leftAlign.dock.hitCenter : null }, right: { dockDelta: rightAlign.dockDelta, progressDelta: rightAlign.progressDelta, hit: rightAlign.dock ? rightAlign.dock.hitCenter : null } })

    // left pill
    const locDualLeft = assertLoc(await locate(PRIMARY_TITLE, 'first'), 'dual-left')
    if (locDualLeft.expected !== FIRST_SENTENCE) throw new Error('dual-left unexpected sentence: ' + locDualLeft.expected)
    await dragReal(locDualLeft.sx, locDualLeft.sy, locDualLeft.ex, locDualLeft.ey, { label: 'dual-drag-left' })
    await waitPill()
    await sleep(350)
    const sDualLeftPill = await snapshot()
    const leftPill = visiblePills(sDualLeftPill)[0] || null
    const leftPillGeom = pillGeometry(locDualLeft, leftPill)
    await shot('21-dual-left-pill.png')
    const leftPaneBox = leftReader ? leftReader.scrollerBox : null
    addCheck('dual-left-pill-belongs-to-left-pane', 'dual-pane',
      !!leftPill && sDualLeftPill.pills.filter(p => p.visible).length === 1 && leftPill.instance === locDualLeft.instance && leftPill.z === '64' && leftPill.hitInside && !!leftPillGeom && leftPillGeom.insidePane && !!leftPaneBox && leftPill.box.left >= leftPaneBox.left - 1.5 && leftPill.box.right <= leftPaneBox.right + 1.5,
      { pillCount: 1, instanceMatchesLeftReader: true, insideLeftPane: true, hitInside: true },
      { pill: leftPill ? { instance: leftPill.instance, box: leftPill.box, z: leftPill.z, hitInside: leftPill.hitInside } : null, leftReaderInstance: locDualLeft.instance, leftPaneBox, geometry: leftPillGeom, visiblePills: sDualLeftPill.pills.filter(p => p.visible).length })

    // right pill (different sentence -> text distinguishes the panes)
    const locDualRight = assertLoc(await locate(SECOND_TITLE, 'sentence2'), 'dual-right')
    if (locDualRight.expected !== SENTENCE2) throw new Error('dual-right unexpected sentence: ' + locDualRight.expected)
    await dragReal(locDualRight.sx, locDualRight.sy, locDualRight.ex, locDualRight.ey, { label: 'dual-drag-right' })
    await waitPill()
    await sleep(350)
    const sDualRightPill = await snapshot()
    const rightPill = visiblePills(sDualRightPill)[0] || null
    const rightPillGeom = pillGeometry(locDualRight, rightPill)
    const rightPaneBox = rightReader ? rightReader.scrollerBox : null
    await shot('22-dual-right-pill.png')
    addCheck('dual-right-pill-belongs-to-right-pane-not-left', 'dual-pane',
      !!rightPill && sDualRightPill.pills.filter(p => p.visible).length === 1 && rightPill.instance === locDualRight.instance && rightPill.instance !== locDualLeft.instance && rightPill.z === '64' && rightPill.hitInside && !!rightPillGeom && rightPillGeom.insidePane && !!rightPaneBox && rightPill.box.left >= rightPaneBox.left - 1.5 && rightPill.box.right <= rightPaneBox.right + 1.5,
      { pillCount: 1, leftPillCleared: true, instanceMatchesRightReader: true, differsFromLeftReader: true, insideRightPane: true },
      { rightPill: rightPill ? { instance: rightPill.instance, box: rightPill.box, z: rightPill.z, hitInside: rightPill.hitInside } : null, rightReaderInstance: locDualRight.instance, leftReaderInstance: locDualLeft.instance, rightPaneBox, geometry: rightPillGeom, visiblePills: sDualRightPill.pills.filter(p => p.visible).length })
    M.sections.dual = { left: { loc: { sentence: locDualLeft.expected, instance: locDualLeft.instance, pane: locDualLeft.pane }, pill: leftPill, geometry: leftPillGeom }, right: { loc: { sentence: locDualRight.expected, instance: locDualRight.instance, pane: locDualRight.pane }, pill: rightPill, geometry: rightPillGeom } }
    if (!rightPill) throw new Error('no right pill to click')

    // click right pill -> composer quote must be right pane's SENTENCE2
    await clickAt(rightPill.center.x, rightPill.center.y, 'click-dual-right-pill', { waitMs: 1000 })
    await sleep(350)
    const sDualRightQuoted = await snapshot()
    await shot('23-dual-right-quoted.png')
    addCheck('dual-right-pill-quotes-right-sentence-into-shared-composer', 'dual-pane',
      sDualRightQuoted.composer.quotes.length === 1 && norm(sDualRightQuoted.composer.previews[0] ? sDualRightQuoted.composer.previews[0].textContent : '') === SENTENCE2 && String(sDualRightQuoted.composer.text || '').trim().includes(PREFIX) && sDualRightQuoted.composer.editable === true && sDualRightQuoted.composer.activeInComposer === true && sDualRightQuoted.pills.length === 0 && sDualRightQuoted.toasts.filter(t => t.visible).length === 0,
      { quoteNodes: 1, previewEqualsRightPaneSentence2: true, prefixPreserved: true, focusInComposer: true, pillGone: true },
      { composer: { text: sDualRightQuoted.composer.text.slice(0, 260), quotes: sDualRightQuoted.composer.quotes.length, previewTextContent: sDualRightQuoted.composer.previews[0] ? sDualRightQuoted.composer.previews[0].textContent : null, activeInComposer: sDualRightQuoted.composer.activeInComposer, editable: sDualRightQuoted.composer.editable }, pills: sDualRightQuoted.pills.length, toasts: sDualRightQuoted.toasts, expected: SENTENCE2 })
    await pressCtrlZ('undo-dual-right-quote')
    await sleep(650)
    const sDualRightUndone = await snapshot()
    addCheck('dual-right-quote-undo-once', 'dual-pane',
      sDualRightUndone.composer.quotes.length === 0 && norm(sDualRightUndone.composer.text) === PREFIX && sDualRightUndone.composer.activeInComposer === true,
      { quotes: 0, prefixPreserved: true },
      { composer: { text: sDualRightUndone.composer.text, quotes: sDualRightUndone.composer.quotes.length, activeInComposer: sDualRightUndone.composer.activeInComposer } })

    // left again -> click -> FIRST_SENTENCE
    await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
    await sleep(200)
    const locDualLeft2 = assertLoc(await locate(PRIMARY_TITLE, 'first'), 'dual-left-2')
    await dragReal(locDualLeft2.sx, locDualLeft2.sy, locDualLeft2.ex, locDualLeft2.ey, { label: 'dual-drag-left-2' })
    await waitPill()
    await sleep(300)
    const sDualLeftPill2 = await snapshot()
    const leftPill2 = visiblePills(sDualLeftPill2)[0] || null
    if (!leftPill2) throw new Error('no left pill for second pass')
    await clickAt(leftPill2.center.x, leftPill2.center.y, 'click-dual-left-pill', { waitMs: 1000 })
    await sleep(350)
    const sDualLeftQuoted = await snapshot()
    await shot('24-dual-left-quoted.png')
    addCheck('dual-left-pill-quotes-left-sentence-into-shared-composer', 'dual-pane',
      leftPill2.instance === locDualLeft2.instance && sDualLeftQuoted.composer.quotes.length === 1 && norm(sDualLeftQuoted.composer.previews[0] ? sDualLeftQuoted.composer.previews[0].textContent : '') === FIRST_SENTENCE && String(sDualLeftQuoted.composer.text || '').trim().includes(PREFIX) && sDualLeftQuoted.composer.activeInComposer === true && sDualLeftQuoted.pills.length === 0,
      { leftPillInstanceMatches: true, quoteNodes: 1, previewEqualsLeftPaneSentence1: true, prefixPreserved: true, focusInComposer: true },
      { pillInstance: leftPill2.instance, leftReaderInstance: locDualLeft2.instance, composer: { text: sDualLeftQuoted.composer.text.slice(0, 260), quotes: sDualLeftQuoted.composer.quotes.length, previewTextContent: sDualLeftQuoted.composer.previews[0] ? sDualLeftQuoted.composer.previews[0].textContent : null, activeInComposer: sDualLeftQuoted.composer.activeInComposer, editable: sDualLeftQuoted.composer.editable }, pills: sDualLeftQuoted.pills.length, expected: FIRST_SENTENCE })
    await pressCtrlZ('undo-dual-left-quote')
    await sleep(650)
    const sDualLeftUndone = await snapshot()
    addCheck('dual-left-quote-undo-once', 'dual-pane',
      sDualLeftUndone.composer.quotes.length === 0 && norm(sDualLeftUndone.composer.text) === PREFIX && sDualLeftUndone.composer.activeInComposer === true,
      { quotes: 0, prefixPreserved: true },
      { composer: { text: sDualLeftUndone.composer.text, quotes: sDualLeftUndone.composer.quotes.length, activeInComposer: sDualLeftUndone.composer.activeInComposer } })
    M.sections.dual.composerAfter = { rightQuoted: sDualRightQuoted.composer.previews[0] ? sDualRightQuoted.composer.previews[0].textContent : null, leftQuoted: sDualLeftQuoted.composer.previews[0] ? sDualLeftQuoted.composer.previews[0].textContent : null }
    timeline.push({ step: 'dual-pane-done', atMs: Date.now() - START_MS })

    // leave dual-pane back to single-column push
    const normalizedBack = await normalizeLayout()
    await sleep(600)
    const sDualClosed = await snapshot()
    M.sections.dualCleanup = { normalize: normalizedBack, snapshot: slimState(sDualClosed) }
    addCheck('dual-pane-cleanup-single-reader-restored', 'dual-pane',
      normalizedBack.ok && sDualClosed.sidebar.open === true && sDualClosed.sidebar.mode !== 'fullscreen' && shownPanes(sDualClosed).length === 1 && sDualClosed.readers.filter(r => r.visible).length === 1 && sDualClosed.readers[0].title === PRIMARY_TITLE && sDualClosed.readers[0].blocks > 0 && alignment(sDualClosed, PRIMARY_TITLE).dockAligned && sDualClosed.docks.filter(d => d.visible).length === 1,
      { singlePane: 1, singleReader: PRIMARY_TITLE, mode: 'push', sidebarOpen: true, dockAligned: true },
      { normalizeOk: normalizedBack.ok, trace: normalizedBack.trace, sidebar: sDualClosed.sidebar, panes: shownPanes(sDualClosed).map(p => p.id), readers: sDualClosed.readers.map(r => ({ title: r.title, visible: r.visible, blocks: r.blocks })), docks: sDualClosed.docks.map(d => ({ title: d.title, visible: d.visible })), align: alignment(sDualClosed, PRIMARY_TITLE) })
    timeline.push({ step: 'dual-cleanup-done', atMs: Date.now() - START_MS })

    /* ── snapshot errors during run before cleanup ── */
    errorsDuringRun = pageErrors.slice()
    cleanupErrorStart = pageErrors.length

    /* ── 8. restore state ── */
    stage.current = 'cleanup'
    if (opts.restore) {
      restoreResult = await restoreState(initialViewport)
      report.restore = restoreResult.info
      await sleep(400)
      const sFinal = await snapshot()
      M.sections.final = slimState(sFinal)
      const finalAlign = alignment(sFinal, PRIMARY_TITLE)
      const finalComposerClean = sFinal.composer.exists && sFinal.composer.editable && sFinal.composer.quotes.length === 0 && norm(sFinal.composer.text) === ''
      addCheck('restored-editable-session-single-long-doc-clean-draft', 'cleanup',
        sFinal.sidebar.open === true && sFinal.sidebar.mode !== 'fullscreen' && shownPanes(sFinal).length === 1 && sFinal.readers.length === 1 && sFinal.readers[0].title === PRIMARY_TITLE && sFinal.readers[0].visible && sFinal.readers[0].blocks > 0 && finalAlign.dockAligned && finalAlign.dockCenterHitOwn && finalComposerClean && sFinal.pills.length === 0 && sFinal.panels.length === 0 && sFinal.dialogs.length === 0 && sFinal.overlays.length === 0 && sFinal.composer.exists === true,
        { sidebarOpen: true, mode: 'push', reader: PRIMARY_TITLE, draftEmpty: true, noPanelsDialogsPills: true, dockAligned: true, editable: true },
        { sidebar: sFinal.sidebar, panes: shownPanes(sFinal).map(p => p.id), readers: sFinal.readers.map(r => ({ title: r.title, visible: r.visible, blocks: r.blocks })), align: { dockAligned: finalAlign.dockAligned, dockDelta: finalAlign.dockDelta, hit: finalAlign.dock ? finalAlign.dock.hitCenter : null }, composer: sFinal.composer.exists ? { editable: sFinal.composer.editable, text: sFinal.composer.text, quotes: sFinal.composer.quotes.length } : { exists: false }, pills: sFinal.pills.length, panels: sFinal.panels.length, dialogs: sFinal.dialogs.length, overlays: sFinal.overlays.length, workspace: sFinal.workspace, viewport: sFinal.viewport },
        'Restore: close overlays/panels, clear the draft via Reader setDraft(""), clear selection, exit fullscreen / close extra panes, reload, dismiss host onboarding, verify the editable session is back on long-doc with an empty draft.')
    } else {
      report.restore = { skipped: true }
      addCheck('restored-editable-session-single-long-doc-clean-draft', 'cleanup', true, { skipped: true }, { skipped: true }, 'warn', '--no-restore was passed; final state left as-is.')
    }
    report.final = slimState(await snapshot())

    const errorsDuringCleanup = pageErrors.slice(cleanupErrorStart)
    report.pageErrorsDuringCleanup = errorsDuringCleanup

    /* ── errors ── */
    const envErrors = errorsDuringRun.filter(e => ENV_NETWORK_RE.test(e.text || ''))
    const fatalErrors = errorsDuringRun.filter(e => {
      if (e.kind === 'console.warning' || e.kind === 'log.warning') return false
      if (ENV_NETWORK_RE.test(e.text || '')) return false
      return true
    })
    const warnings = errorsDuringRun.filter(e => (e.kind === 'console.warning' || e.kind === 'log.warning') && !ENV_NETWORK_RE.test(e.text || ''))
    addCheck('no-new-page-errors-during-run', 'errors', fatalErrors.length === 0 && envErrors.length === 0 && warnings.length === 0,
      { newExceptions: 0, newConsoleErrors: 0, newLogErrors: 0, newWarnings: 0 },
      { totalNew: errorsDuringRun.length, fatal: fatalErrors, envNetworkIgnored: envErrors.map(e => ({ kind: e.kind, text: e.text.slice(0, 160) })), warnings: warnings.map(e => ({ kind: e.kind, text: e.text.slice(0, 160) })) },
      'Page errors are cleared after reload + onboarding dismissal + baseline settle. Only events raised during the run count; known environment-sleep network noise is listed separately and never fails the run.')
    if (opts.restore) {
      const cleanupFatal = errorsDuringCleanup.filter(e => !(e.kind === 'console.warning' || e.kind === 'log.warning') && !ENV_NETWORK_RE.test(e.text || ''))
      addWarn('cleanup-no-new-page-errors', 'cleanup', cleanupFatal.length === 0, { cleanupFatalErrors: 0 }, { cleanupErrors: errorsDuringCleanup.map(e => ({ kind: e.kind, text: e.text.slice(0, 160) })) })
    }
    report.pageErrorsDuringRun = errorsDuringRun
    report.pageErrorsEnvIgnored = envErrors
    report.pageErrorsFatal = fatalErrors
    report.pageErrorsWarnings = warnings
    event('run-complete')
  } catch (error) {
    fatalError = { message: String(error?.message || error), stack: String(error?.stack || '').slice(0, 3000), atMs: Date.now() - START_MS, stage: stage.current }
    console.error('\nFATAL during stage', stage.current, ':', fatalError.message)
    // best-effort reload to drop any stuck drag / open modal; only when restore is on
    if (opts.restore && cdp && !cdp.closed) {
      try {
        await sleep(200)
        await reloadPage()
        await waitFor(pageAppReady, [], { timeoutMs: 20000, label: 'app-ready-after-fatal' }).catch(() => null)
        const ob = await dismissOnboarding()
        const norm = await normalizeLayout()
        await clearDraft()
        report.restore = { fatalRecovery: true, onboarding: ob, normalize: norm.ok, trace: norm.trace }
        await sleep(500)
        try { await shot('99-fatal-recovery.png') } catch {}
        report.final = slimState(await snapshot())
      } catch (recoveryError) {
        report.restore = { fatalRecovery: true, error: String(recoveryError?.message || recoveryError) }
      }
    }
  }

  /* ── final report ── */
  const checks = RUN.checks.slice()
  if (fatalError) {
    checks.push({ id: 'run-completed-without-fatal-error', group: 'harness', severity: 'error', ok: false, expected: { fatalError: null }, actual: fatalError })
  }
  const failedErrors = checks.filter(c => !c.ok && c.severity === 'error')
  const failedWarnings = checks.filter(c => !c.ok && c.severity === 'warn')
  const verdict = failedErrors.length === 0 && !fatalError ? 'PASS' : 'FAIL'
  const exitCode = verdict === 'PASS' ? 0 : 1
  if (!errorsDuringRun.length && pageErrors.length) {
    // fatal path: include anything captured since baseline for diagnosis
    errorsDuringRun = pageErrors.slice()
  }
  const finishedAt = new Date()
  report.finishedAt = finishedAt.toISOString()
  report.durationMs = finishedAt.getTime() - START_MS
  report.verdict = verdict
  report.exitCode = exitCode
  report.fatalError = fatalError
  report.checks = checks
  report.summary = {
    total: checks.length,
    passed: checks.filter(c => c.ok).length,
    failedErrors: failedErrors.length,
    failedWarnings: failedWarnings.length,
    failedIds: failedErrors.map(c => c.id),
    warningIds: failedWarnings.map(c => c.id),
  }
  report.interactions = RUN.interactions
  report.interactionCounts = {
    total: RUN.interactions.length,
    mouse: RUN.interactions.filter(i => i.mode === 'cdp-mouse').length,
    key: RUN.interactions.filter(i => i.mode === 'cdp-key').length,
    input: RUN.interactions.filter(i => i.mode === 'cdp-input').length,
    jsClicks: RUN.interactions.filter(i => i.label && /js-click|el\.click/.test(i.label)).length,
  }
  report.instrumentation = RUN.instrumentation
  report.waits = RUN.waits
  report.events = RUN.events
  report.screenshots = RUN.screenshots
  report.timeline = timeline
  report.measurements = M.sections
  report.observations = [
    'Quote ordering after the first insertion: the first quote (prefix just typed, caret at end) is inserted after the prefix. Later insertions after Ctrl+Z / interactions land at the host composer caret, which can be index 0, so the typed prefix is retained AFTER the quote (`[quote]\\n 请解释这段话：`). The reader only passes text through inputActions.insertQuote; insertion position is host Lexical behavior. Checks require the prefix to be retained, not to stay first.',
    'Real drag across the code Copy label activates the button (label flips Copy -> Copied) and copies the code; user-select:none means no text selection and no pill. For the guard test, user-select:text is forced on .v2-copy / .v2-code-lang; "Copied" / "TYPESCRIPT" then become real selections and still produce no pill.',
    'Multi-paragraph quote: the host preview innerText collapses whitespace, but preview/quote textContent and the persisted draft.quotes[0].text keep the "\\n\\n" paragraph break and the exact expected 937-character quote text.',
    'The host "开始使用" onboarding dialog reappears after every reload in this isolated bench; the script dismisses it with a real click before starting actions and again after the restore reload.',
  ]
  report.pageErrorsTotalCaptured = pageErrors.length
  report.pageErrorsBaselineCleared = report.pageErrorsBeforeBaseline || 0

  try {
    const finalSnap = await snapshot()
    report.finalState = slimState(finalSnap)
    report.finalViewport = finalSnap.viewport
  } catch { /* page may be gone; already recorded */ }

  writeFileSync(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 1))
  const summary = formatSummary(report)
  writeFileSync(join(OUT_DIR, 'summary.txt'), summary + '\n')
  console.log('\n' + summary)
  if (cdp) { try { cdp.close() } catch {} }
  process.exitCode = exitCode
}

/* ─────────────────────────────── restore ─────────────────────────────── */

async function restoreState(initialViewport) {
  const info = { steps: [] }
  const push = (step, detail) => { info.steps.push({ step, ...detail }) }
  // close host overlays / menus / panels / pills with Escape
  for (let i = 0; i < 3; i++) {
    const s = await snapshot()
    if (!s.dialogs.length && !s.menus.length && !s.panels.length && !s.pills.length) break
    await pressEscape('cleanup-escape-' + i)
  }
  let s = await snapshot()
  if (s.dialogs.length) {
    const d = await evalPage(pageFindDialog)
    if (d.close) { await clickAt(d.close.x, d.close.y, 'cleanup-close-dialog', { waitMs: 500 }) }
    push('close-dialog', { hadDialogs: s.dialogs.length })
  }
  if (s.panels.length) {
    const b = await evalPage(() => { const p = document.querySelector('[data-v2-panel] .v2-panel-close'); if (!p) return null; const r = p.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
    if (b) { await clickAt(b.x, b.y, 'cleanup-close-panel', { waitMs: 350 }); push('close-panel-button', { ok: true }) }
  }
  // clear selection
  await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
  // clear draft
  const cleared = await clearDraft()
  push('clear-draft', { ok: cleared.ok, via: cleared.via })
  await sleep(300)
  // normalize layout (close extra panes, exit fullscreen, ensure sidebar open + long-doc)
  const norm = await normalizeLayout()
  push('normalize-layout', { ok: norm.ok, trace: norm.trace })
  await evalPage(pageResetScrollTop)
  await sleep(400)
  // final reload + onboarding + ensure layout + verify draft
  await reloadPage()
  await waitFor(pageAppReady, [], { timeoutMs: 30000, label: 'app-ready-after-restore' })
  await sleep(500)
  const onboarding = await dismissOnboarding()
  push('reload-onboarding', onboarding)
  await sleep(500)
  const norm2 = await normalizeLayout()
  push('normalize-after-reload', { ok: norm2.ok, trace: norm2.trace })
  await sleep(650)
  const sPre = await snapshot()
  if (!(sPre.composer.exists && sPre.composer.quotes.length === 0 && String(sPre.composer.text || '').trim() === '')) {
    const cleared2 = await clearDraft()
    push('clear-draft-after-reload', { ok: cleared2.ok, via: cleared2.via })
    await sleep(400)
  } else {
    push('draft-after-reload', { empty: true })
  }
  await evalPage(() => { const s = getSelection(); if (s) s.removeAllRanges(); return true })
  await evalPage(pageResetScrollTop)
  await sleep(700)
  const sFinal = await snapshot()
  await shot('25-restored-state.png')
  push('final-viewport', { viewport: sFinal.viewport, initialViewport })
  return { info, state: sFinal }
}

/* ─────────────────────────────── summary formatter ─────────────────────────────── */

function formatSummary(report) {
  const lines = []
  const failed = report.checks.filter(c => !c.ok && c.severity === 'error')
  const warned = report.checks.filter(c => !c.ok && c.severity === 'warn')
  lines.push('Better Markdown Reading v2 — layers / sidebar chrome / quote pill regression')
  lines.push('verify-layers-quote.mjs v' + report.scriptVersion + '  |  tag: ' + report.tag)
  lines.push('='.repeat(96))
  lines.push(`VERDICT: ${report.verdict}   exitCode: ${report.exitCode}   duration: ${report.durationMs} ms   checks: ${report.summary.total} total / ${report.summary.passed} passed / ${report.summary.failedErrors} failed / ${report.summary.failedWarnings} warnings`)
  lines.push(`started: ${report.startedAt}   finished: ${report.finishedAt}`)
  lines.push(`target: ${report.target ? report.target.url : '(n/a)'}   workspace: ${report.workspace || '(n/a)'}`)
  lines.push(`viewport: ${report.initial ? JSON.stringify(report.initial.viewport) : '(n/a)'} -> final ${report.finalViewport ? JSON.stringify(report.finalViewport) : '(n/a)'}`)
  lines.push(`lib under test: ${report.lib ? `${report.lib.path} ${report.lib.bytes} bytes (${report.lib.kib} KiB), mtime ${report.lib.mtime}` : '(n/a)'}`)
  lines.push(`options: ${JSON.stringify(report.options)}   onboarding: ${JSON.stringify(report.onboarding || null)}`)
  if (report.fatalError) {
    lines.push('')
    lines.push('FATAL ERROR: ' + report.fatalError.message)
    lines.push('  stage: ' + report.fatalError.stage + '  atMs: ' + report.fatalError.atMs)
    lines.push('  stack: ' + String(report.fatalError.stack || '').split('\n').slice(0, 6).join('\n         '))
  }
  lines.push('')
  if (failed.length) {
    lines.push('FAILED CHECKS (error):')
    for (const c of failed) {
      lines.push(`  ✗ [${c.group}] ${c.id}`)
      lines.push(`      expected: ${compact(c.expected)}`)
      lines.push(`      actual:   ${compact(c.actual)}`)
      if (c.note) lines.push(`      note:     ${c.note}`)
    }
    lines.push('')
  }
  if (warned.length) {
    lines.push('WARNINGS:')
    for (const c of warned) {
      lines.push(`  ! [${c.group}] ${c.id}`)
      lines.push(`      expected: ${compact(c.expected)}`)
      lines.push(`      actual:   ${compact(c.actual)}`)
      if (c.note) lines.push(`      note:     ${c.note}`)
    }
    lines.push('')
  }
  if (report.observations && report.observations.length) {
    lines.push('OBSERVATIONS:')
    for (const o of report.observations) lines.push('  - ' + o)
    lines.push('')
  }
  lines.push('KEY MEASUREMENTS:')
  const m = report.measurements || {}
  const add = (label, value) => lines.push(`  - ${label}: ${typeof value === 'string' ? value : compact(value, 700)}`)
  if (m.collapse) add('collapse chrome', m.collapse.chrome)
  if (m.collapsedShortcuts) add('shortcuts while collapsed', { panelsAfterCtrlF: m.collapsedShortcuts.panelsAfterCtrlF, panelsAfterSlash: m.collapsedShortcuts.panelsAfterSlash, searchInputs: m.collapsedShortcuts.searchInputs, sidebarOpenAfter: m.collapsedShortcuts.sidebarOpenAfter })
  if (m.expand) add('expand alignment', { dockDelta: m.expand.align.dockDelta, progressDelta: m.expand.align.progressDelta, centerHit: m.expand.align.dock ? m.expand.align.dock.hitCenter : null, topHit: m.expand.align.dock ? m.expand.align.dock.hitAtTop : null })
  if (m.settings) add('settings open', { dialog: m.settings.settingsOpen.dialogs, overlay: m.settings.settingsOpen.overlays, dock: m.settings.dock, pillBeforeOpen: m.settings.pillBefore ? { visible: m.settings.pillBefore.visible, z: m.settings.pillBefore.z } : null })
  if (m.pillUnderSettings) add('settings pill-under-overlay', { pill: m.pillUnderSettings.pill ? { visible: m.pillUnderSettings.pill.visible, z: m.pillUnderSettings.pill.z, hitInsidePill: m.pillUnderSettings.pill.hitInside, hit: m.pillUnderSettings.pill.hit } : null, overlayZ: m.pillUnderSettings.overlayZ })
  if (m.settingsKeyboard) add('settings keyboard', { closedByFirstEscape: m.settingsKeyboard.closedByFirstEscape, settingsClosed: m.settingsKeyboard.settingsClosed, keyLog: m.settingsKeyboard.keyLog })
  if (m.afterSettings) add('settings closed', { dockAligned: m.afterSettings.align.dockAligned, hit: m.afterSettings.align.hit })
  if (m.quoteFlow) {
    add('quote pre-release', m.quoteFlow.preRelease)
    if (m.quoteFlow.pill) add('quote pill', { text: m.quoteFlow.pill.text, aria: m.quoteFlow.pill.aria, title: m.quoteFlow.pill.title, z: m.quoteFlow.pill.z, position: m.quoteFlow.pill.position, bg: m.quoteFlow.pill.backgroundColor, radius: m.quoteFlow.pill.borderRadius, hasIcon: m.quoteFlow.pill.hasIcon, box: m.quoteFlow.pill.box, instance: m.quoteFlow.pill.instance })
    add('quote pill geometry', m.quoteFlow.geometry)
    if (m.quoteFlow.inserted) add('quote inserted', m.quoteFlow.inserted.actual)
    if (m.quoteFlow.undone) add('quote undone', { composer: m.quoteFlow.undone.snapshot.composer, draftQuotes: (m.quoteFlow.undone.draft && m.quoteFlow.undone.draft.quotes || []).length })
  }
  if (m.backward) add('backward pill', { direction: m.backward.direction, geometry: m.backward.geometry, pill: m.backward.pill ? { box: m.backward.pill.box, hitInside: m.backward.pill.hitInside } : null })
  if (m.outsideClick) add('outside click', { pillBefore: m.outsideClick.pillBefore, click: m.outsideClick.click, pillAfter: m.outsideClick.after.pills.length })
  if (m.scroll) add('scroll', { pillBefore: m.scroll.pillBefore, scrollBefore: m.scroll.scrollBefore, wheelScrollTop: m.scroll.wheelScrollTop, scrollAfter: m.scroll.scrollAfter, mode: m.scroll.scrollMode, pillsAfter: m.scroll.after.pills.length })
  if (m.searchPanel) add('search input/panel selection', { typed: m.searchPanel.typed, inputDrag: m.searchPanel.inputDrag, inputAll: m.searchPanel.inputAll ? { value: m.searchPanel.inputAll.value, start: m.searchPanel.inputAll.selectionStart, end: m.searchPanel.inputAll.selectionEnd } : null, panelSelection: m.searchPanel.panelSelection ? { text: m.searchPanel.panelSelection.text, pills: m.searchPanel.snapshot ? m.searchPanel.snapshot.pills.length : null } : null })
  if (m.codeCopy) add('code Copy/Lang selection', { copyBox: m.codeCopy.boxes.copy, copyText: m.codeCopy.boxes.copyText, realDrag: m.codeCopy.realDrag, forcedCopy: { selection: m.codeCopy.forcedCopy.selection, pills: m.codeCopy.forcedCopy.pills, sel: m.codeCopy.forcedCopy.forced && m.codeCopy.forcedCopy.forced.sel }, forcedLang: { selection: m.codeCopy.forcedLang.selection, pills: m.codeCopy.forcedLang.pills, sel: m.codeCopy.forcedLang.forced && m.codeCopy.forcedLang.forced.sel } })
  if (m.multiParagraph) add('multi-paragraph', m.multiParagraph.inserted)
  if (m.failure) add('failure toast + retry', { afterFailedClick: { toasts: m.failure.afterClick.toasts, selection: m.failure.afterClick.selection, composer: m.failure.afterClick.composer, pills: m.failure.afterClick.pills }, retry: m.failure.retry ? { toastGone: m.failure.retry.toastGone, restored: m.failure.retry.restored, after: m.failure.retry.after.composer } : null })
  if (m.resize && !m.resize.error) add('resize (optional)', m.resize)
  if (m.dual) {
    add('dual left', { sentence: m.dual.left.loc.sentence, instance: m.dual.left.loc.instance, pane: m.dual.left.loc.pane, pill: m.dual.left.pill ? { instance: m.dual.left.pill.instance, box: m.dual.left.pill.box, z: m.dual.left.pill.z, hitInside: m.dual.left.pill.hitInside } : null, geometry: m.dual.left.geometry })
    add('dual right', { sentence: m.dual.right.loc.sentence, instance: m.dual.right.loc.instance, pane: m.dual.right.loc.pane, pill: m.dual.right.pill ? { instance: m.dual.right.pill.instance, box: m.dual.right.pill.box, z: m.dual.right.pill.z, hitInside: m.dual.right.pill.hitInside } : null, geometry: m.dual.right.geometry })
    add('dual composer results', m.dual.composerAfter)
  }
  if (m.dualCleanup) add('dual cleanup', { normalizeOk: m.dualCleanup.normalize.ok, sidebar: m.dualCleanup.snapshot.sidebar, panes: m.dualCleanup.snapshot.panes.length, readers: m.dualCleanup.snapshot.readers.map(r => [r.title, r.visible, r.blocks]), docks: m.dualCleanup.snapshot.docks.map(d => [d.title, d.visible]) })
  if (m.final) add('final state', { sidebar: m.final.sidebar, panes: m.final.panes.length, readers: m.final.readers.map(r => [r.title, r.visible, r.blocks]), composer: m.final.composer, pills: m.final.pills.length, panels: m.final.panels.length, dialogs: m.final.dialogs.length })
  lines.push('')
  lines.push('PAGE ERRORS:')
  lines.push(`  - new during run: ${(report.pageErrorsDuringRun || []).length}  (fatal: ${(report.pageErrorsFatal || []).length}, ignored env-network: ${(report.pageErrorsEnvIgnored || []).length}, warnings: ${(report.pageErrorsWarnings || []).length})`)
  for (const e of (report.pageErrorsFatal || []).slice(0, 8)) lines.push(`      FATAL ${e.kind}: ${e.text.slice(0, 240)}`)
  for (const e of (report.pageErrorsEnvIgnored || []).slice(0, 4)) lines.push(`      env-ignored ${e.kind}: ${e.text.slice(0, 160)}`)
  for (const e of (report.pageErrorsWarnings || []).slice(0, 6)) lines.push(`      warning ${e.kind}: ${e.text.slice(0, 180)}`)
  if (report.pageErrorsDuringCleanup && report.pageErrorsDuringCleanup.length) lines.push(`  - during cleanup (recorded, not counted): ${report.pageErrorsDuringCleanup.length}`)
  lines.push(`  - errors before baseline cleared: ${report.pageErrorsBaselineCleared || 0}`)
  lines.push('')
  lines.push('SCREENSHOTS:')
  for (const s of report.screenshots || []) lines.push('  - ' + s)
  lines.push('')
  lines.push('CHECKS:')
  for (const c of report.checks) {
    const tag = c.ok ? 'PASS' : (c.severity === 'warn' ? 'WARN' : 'FAIL')
    lines.push(`  ${tag}  [${c.group}] ${c.id}`)
  }
  return lines.join('\n')
}

main().catch(error => {
  console.error('[layers-quote] fatal:', error?.stack || error)
  process.exitCode = 1
})
