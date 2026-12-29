#!/usr/bin/env node
/**
 * verify-multipane.mjs — independent end-to-end regression for two concurrent
 * Better Markdown Reading v2 readers (DSH right-sidebar split panes).
 *
 * What it proves (fixed build must pass every error-level check):
 *   1. Two readers mounted in two split panes each get their own `.v2-dock`
 *      top bar anchored to their own scroller (left/top/width within 1px),
 *      visible, hittable at the pane top, with correct title/buttons/theme.
 *   2. Each `.v2-progress` anchors to its own pane and belongs to its reader.
 *   3. Outline / settings / search panels opened from either dock are anchored
 *      inside their own pane and contain/belong to their own reader.
 *   4. Changing theme or font in one pane affects only that pane's reader,
 *      dock, progress, panels and tokens; the other pane is untouched.
 *   5. Keyboard routing: Escape closes the focused instance's panel and returns
 *      focus to that same dock's button; Ctrl+F / "/" open the focused pane's
 *      own search panel.
 *   6. Closing the right reader tab leaves the left reader's chrome anchored;
 *      exiting fullscreen re-anchors chrome to the resized scroller; a fresh
 *      single-column open is regression-free.
 *   7. No shared pane/theme variables are written to <html>; no fatal page
 *      errors occur.
 *
 * Usage:
 *   node bench/scripts/verify-multipane.mjs [options]
 *
 * Options:
 *   --expect=fixed|bug|auto   expected build behavior (default: env MULTIPANE_EXPECT or auto)
 *   --baseline                alias for --expect=bug (reproduces the old shared-<html> bug;
 *                             exits 0 only when the bug is actually reproduced)
 *   --fixed                   alias for --expect=fixed
 *   --tag=<name>              output dir = bench/out/multipane-<name> (default: baseline | fixed)
 *   --no-reset                do not clear sidebar layout / reload before building (uses current page)
 *   --no-restore              do not restore the initial layout/settings + reload at the end
 *   --help
 *
 * Default flow (reset=true): capture initial layout+settings, clear
 * `dsh.sidebar-right.v1.*`, reload, build the two-pane scenario purely through
 * the UI (open right sidebar -> fullscreen -> split -> open files in each pane),
 * run all checks, then restore the initial layout+settings and reload.
 *
 * Evidence written to bench/out/multipane-<tag>/: report.json, summary.txt,
 * screenshots NN-*.png. Exit code: 0 = pass (or bug reproduced in baseline
 * mode), 1 = failure (or bug NOT reproduced in baseline mode).
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { BENCH_ROOT, connect, dismissOverlays, sleep } from './bench-lib.mjs'

const SCRIPT_VERSION = '1.1.0'
const EXPECT = Object.freeze({
  left: Object.freeze({ file: 'small-doc.md', title: 'small-doc' }),
  right: Object.freeze({ file: 'long-annotated.md', title: 'long-annotated' }),
})
const NEXT_THEME = Object.freeze({ paper: 'sepia', sepia: 'light', light: 'dark', dark: 'paper' })
/** Allowed geometric error: the task allows 1px (scroller widths can be .5px on a split grid). */
const TOL = 1.05
const SIDEBAR_KEY_PREFIX = 'dsh.sidebar-right.v1.'
const SETTINGS_KEY = 'dsh.bmr.v2.settings'

/* ───────────────────────────── CLI ───────────────────────────── */

function parseArgs(argv) {
  const opts = {
    expect: process.env.MULTIPANE_EXPECT || 'auto',
    tag: null,
    reset: true,
    restore: true,
    help: false,
  }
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
    else if (name === '--baseline') opts.expect = 'bug'
    else if (name === '--fixed') opts.expect = 'fixed'
    else if (name === '--no-reset') opts.reset = false
    else if (name === '--reset') opts.reset = true
    else if (name === '--no-restore') opts.restore = false
    else if (name === '--tag') opts.tag = take()
    else if (name === '--expect') opts.expect = take()
    else {
      opts.badOption = raw
      opts.help = true
    }
  }
  if (!['auto', 'bug', 'fixed'].includes(opts.expect)) {
    opts.badOption = `--expect=${opts.expect}`
    opts.help = true
  }
  if (!opts.tag) opts.tag = opts.expect === 'bug' ? 'baseline' : 'fixed'
  return opts
}

const HELP = `verify-multipane.mjs — two-pane / multi-reader regression for Better Markdown Reading v2

Usage: node bench/scripts/verify-multipane.mjs [options]

  --expect=fixed|bug|auto   expected behavior (default: env MULTIPANE_EXPECT or auto)
                            fixed: exit 0 only when every hard check passes
                            bug:   exit 0 only when the old shared-<html> bug is reproduced
  --baseline                alias for --expect=bug
  --fixed                   alias for --expect=fixed
  --tag=<name>              evidence directory bench/out/multipane-<name>
                            (default: "baseline" for bug mode, "fixed" otherwise)
  --no-reset                keep current page layout; build only missing pieces via UI
  --no-restore              do not restore the captured layout/settings at the end
  --help                    this text

Environment: MULTIPANE_EXPECT=bug|fixed|auto (CLI wins).
Requires the isolated DSH Web (bench/out/env/dsh-url.txt) and headless Edge CDP
on BENCH_PAGE_PORT (default 9350) — see bench/scripts/launch-env.ps1.
`

/* ───────────────────────────── small utilities ───────────────────────────── */

const round2 = v => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100)
const pxNum = v => {
  if (v == null) return null
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(String(v).trim())
  return m ? Number(m[1]) : null
}
const normText = t => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, 100)

const run = { log: [], waits: [], screenshots: [] }
/* mutable output dir set in main (module-scoped so page helpers can save shots) */
let RUN_OUT = join(BENCH_ROOT, 'out', 'multipane-fixed')

async function evalPage(cdp, fn, ...args) {
  return cdp.evaluate('(' + fn.toString() + ')(' + args.map(a => JSON.stringify(a)).join(',') + ')')
}

async function waitFor(cdp, fn, args = [], { timeoutMs = 8000, intervalMs = 150, label = 'wait' } = {}) {
  const started = Date.now()
  let last = null
  let error = null
  while (Date.now() - started < timeoutMs) {
    try { last = await evalPage(cdp, fn, ...args) } catch (error_) { error = error_.message; last = null }
    if (last) {
      run.waits.push({ label, ok: true, waitedMs: Date.now() - started })
      return { ok: true, waitedMs: Date.now() - started, value: last }
    }
    await sleep(intervalMs)
  }
  run.waits.push({ label, ok: false, waitedMs: Date.now() - started, error })
  return { ok: false, waitedMs: Date.now() - started, value: last, error }
}

/* ───────────────────────────── page-side snapshot ───────────────────────────── */

function pageSnapshot() {
  const r2 = v => Math.round(v * 100) / 100
  const txt = el => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim()
  const norm = t => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, 120)
  const box = el => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: r2(r.left), top: r2(r.top), width: r2(r.width), height: r2(r.height), right: r2(r.right), bottom: r2(r.bottom) }
  }
  const visible = el => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    if (!(r.width > 0 && r.height > 0)) return false
    const cs = getComputedStyle(el)
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01
  }
  const css = (el, name) => (el ? getComputedStyle(el).getPropertyValue(name).trim() : '')
  const tokens = el => el ? {
    bg: css(el, '--v2-bg'), panelBg: css(el, '--v2-panel-bg'), fg: css(el, '--v2-fg'), muted: css(el, '--v2-muted'), accent: css(el, '--v2-accent'),
    paneLeft: css(el, '--v2-pane-left'), paneTop: css(el, '--v2-pane-top'), paneWidth: css(el, '--v2-pane-width'), paneRight: css(el, '--v2-pane-right'),
  } : null
  const titleOfReader = r => norm(r.querySelector('.v2-title')?.innerText)
  const titleOfDock = d => norm(d.querySelector('.v2-toolbar-title')?.innerText)

  const paneEls = [...document.querySelectorAll('[data-dockkit-pane]')].filter(visible).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
  const panes = paneEls.map(p => ({
    paneId: p.getAttribute('data-dockkit-pane'),
    contentId: p.getAttribute('data-dockkit-content'),
    column: p.getAttribute('data-dockkit-column'),
    active: p.getAttribute('data-dockkit-pane-active') === 'true',
    box: box(p),
  }))

  const readers = [...document.querySelectorAll('[data-v2-reader]')].map(r => {
    const sc = r.closest('[data-textpreview-body]') || r
    const pane = r.closest('[data-dockkit-pane]')
    const paneId = pane ? pane.getAttribute('data-dockkit-pane') : null
    const cs = getComputedStyle(r)
    const scBox = box(sc)
    // Hit-test at the top centre of this reader's own scroller: where its dock must be.
    const hitX = scBox.left + scBox.width / 2
    const hitY = scBox.top + 23
    const hit = document.elementFromPoint(hitX, hitY)
    const hitDock = hit && hit.closest ? hit.closest('.v2-dock') : null
    return {
      title: titleOfReader(r),
      visible: visible(r),
      theme: r.getAttribute('data-v2-theme') || null,
      font: r.getAttribute('data-v2-font') || null,
      paneId,
      paneIndex: paneEls.findIndex(p => p.getAttribute('data-dockkit-pane') === paneId),
      readerBox: box(r),
      scrollerBox: scBox,
      scroll: { top: Math.round(sc.scrollTop), max: Math.max(0, sc.scrollHeight - sc.clientHeight), clientHeight: sc.clientHeight, scrollHeight: sc.scrollHeight },
      blocks: r.querySelectorAll('.v2-block').length,
      headings: r.querySelectorAll('.v2-blocks h1, .v2-blocks h2, .v2-blocks h3, .v2-blocks h4, .v2-blocks h5, .v2-blocks h6').length,
      headingTexts: [...r.querySelectorAll('.v2-blocks h1, .v2-blocks h2, .v2-blocks h3')].slice(0, 12).map(h => norm(h.innerText)),
      tokens: tokens(r),
      style: { color: cs.color, backgroundColor: cs.backgroundColor, fontSize: cs.fontSize },
      topHit: {
        x: hitX, y: hitY,
        tag: hit ? hit.tagName : null,
        cls: hit ? String(hit.className || '').slice(0, 80) : null,
        isDock: !!hitDock,
        dockTitle: hitDock ? titleOfDock(hitDock) : null,
        isOwnReader: !!(hit && (hit === r || r.contains(hit))),
      },
    }
  }).filter(r => r.visible)

  const docks = [...document.querySelectorAll('.v2-dock')].map(d => {
    const b = box(d)
    const cs = getComputedStyle(d)
    const centerHit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
    const centerDock = centerHit && centerHit.closest ? centerHit.closest('.v2-dock') : null
    const actions = [...d.querySelectorAll('.v2-dock-btn')].map(btn => ({
      action: btn.getAttribute('data-v2-action'),
      ariaLabel: btn.getAttribute('aria-label'),
      expanded: btn.getAttribute('aria-expanded'),
      themeCurrent: btn.getAttribute('data-v2-theme-current'),
      visible: visible(btn),
      box: box(btn),
    }))
    const fontButtons = [...d.querySelectorAll('[data-v2-font-step]')].map(btn => ({
      step: btn.getAttribute('data-v2-font-step'),
      ariaLabel: btn.getAttribute('aria-label'),
      visible: visible(btn),
      box: box(btn),
    }))
    return {
      title: titleOfDock(d),
      box: b,
      visible: visible(d),
      theme: d.getAttribute('data-v2-theme') || null,
      tokens: tokens(d),
      computed: { display: cs.display, visibility: cs.visibility, opacity: cs.opacity, backgroundColor: cs.backgroundColor, color: cs.color },
      fontValue: txt(d.querySelector('.v2-toolbar-fontvalue')) || null,
      ariaLabel: d.getAttribute('aria-label'),
      actions,
      fontButtons,
      centerHit: {
        tag: centerHit ? centerHit.tagName : null,
        cls: centerHit ? String(centerHit.className || '').slice(0, 80) : null,
        insideSelf: !!(centerHit && (centerHit === d || d.contains(centerHit))),
        dockTitle: centerDock ? titleOfDock(centerDock) : null,
      },
      inViewport: b.left >= -2 && b.top >= -2 && b.right <= innerWidth + 2 && b.bottom <= innerHeight + 2,
    }
  })

  const progress = [...document.querySelectorAll('.v2-progress')].map(p => {
    const b = box(p)
    const cs = getComputedStyle(p)
    return {
      box: b,
      visible: visible(p),
      theme: p.getAttribute('data-v2-theme') || null,
      tokens: tokens(p),
      computed: { display: cs.display, visibility: cs.visibility, opacity: cs.opacity, backgroundColor: cs.backgroundColor },
      ariaValueNow: p.getAttribute('aria-valuenow'),
      fillTransform: p.querySelector('.v2-progress-fill')?.style.transform || null,
    }
  })

  const panels = [...document.querySelectorAll('[data-v2-panel]')].map(p => {
    const b = box(p)
    const cs = getComputedStyle(p)
    return {
      type: p.getAttribute('data-v2-panel'),
      box: b,
      visible: visible(p),
      theme: p.getAttribute('data-v2-theme') || null,
      tokens: tokens(p),
      title: txt(p.querySelector('.v2-panel-title')),
      ariaLabel: p.getAttribute('aria-label'),
      outlineItems: [...p.querySelectorAll('.v2-outline-item')].map(x => norm(x.innerText)),
      activeTheme: p.querySelector('.v2-theme-card.is-active')?.getAttribute('data-v2-theme-option') || null,
      fontSizeValue: txt(p.querySelector('[data-v2-value="fontSize"]')) || null,
      hasSearchInput: !!p.querySelector('.v2-search-input'),
      focused: p.contains(document.activeElement),
      computed: { display: cs.display, visibility: cs.visibility, opacity: cs.opacity, backgroundColor: cs.backgroundColor, color: cs.color },
    }
  })

  const ae = document.activeElement
  const aeDock = ae && ae.closest ? ae.closest('.v2-dock') : null
  const aePanel = ae && ae.closest ? ae.closest('[data-v2-panel]') : null
  const active = {
    tag: ae ? ae.tagName : null,
    cls: ae ? String(ae.className || '').slice(0, 80) : null,
    ariaLabel: ae && ae.getAttribute ? ae.getAttribute('aria-label') : null,
    action: ae && ae.getAttribute ? ae.getAttribute('data-v2-action') : null,
    inDock: !!aeDock,
    dockTitle: aeDock ? titleOfDock(aeDock) : null,
    inPanel: !!aePanel,
    panelType: aePanel ? aePanel.getAttribute('data-v2-panel') : null,
    inReader: !!(ae && ae.closest && ae.closest('[data-v2-reader]')),
    isSearchInput: !!(ae && ae.classList && ae.classList.contains('v2-search-input')),
  }

  const htmlStyle = document.documentElement.style
  const v2Props = {}
  for (let i = 0; i < htmlStyle.length; i++) {
    const name = htmlStyle[i]
    if (name.startsWith('--v2-')) v2Props[name] = htmlStyle.getPropertyValue(name).trim()
  }

  return {
    capturedAt: new Date().toISOString(),
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    url: location.href,
    sidebar: {
      panelMode: document.querySelector('[data-sidebar-right-panel]')?.getAttribute('data-sidebar-right-panel') || null,
      open: document.querySelector('[data-sidebar-right-open]')?.getAttribute('data-sidebar-right-open') || null,
    },
    panes,
    readers,
    docks,
    progress,
    panels,
    tabs: [...document.querySelectorAll('[role=tab]')].filter(visible).map(t => ({ label: norm(t.innerText), selected: t.getAttribute('aria-selected') === 'true', box: box(t) })),
    active,
    html: {
      inlineStyleText: document.documentElement.getAttribute('style') || '',
      v2Props,
      paneLeft: htmlStyle.getPropertyValue('--v2-pane-left').trim(),
      paneTop: htmlStyle.getPropertyValue('--v2-pane-top').trim(),
      paneWidth: htmlStyle.getPropertyValue('--v2-pane-width').trim(),
      paneRight: htmlStyle.getPropertyValue('--v2-pane-right').trim(),
    },
    settingsRaw: localStorage.getItem('dsh.bmr.v2.settings'),
  }
}

async function snapshot(cdp) {
  return evalPage(cdp, pageSnapshot)
}

async function shot(cdp, name) {
  const png = await cdp.screenshot()
  writeFileSync(join(RUN_OUT, name), png)
  run.screenshots.push(name)
  return name
}

/* ───────────────────────────── clicks & input ───────────────────────────── */

const exprVisibleLabel = label => `(() => { const label = ${JSON.stringify(label)}; return [...document.querySelectorAll('button')].find(b => { const r = b.getBoundingClientRect(); return b.getAttribute('aria-label') === label && r.width > 0 && r.height > 0 && r.left >= 0 && r.left < innerWidth && r.top >= 0 && r.top < innerHeight }) || null })()`
const exprDockButton = (title, action) => `(() => { const docks = [...document.querySelectorAll('.v2-dock')].filter(d => d.getClientRects().length); const d = docks.find(x => ((x.querySelector('.v2-toolbar-title')?.innerText || '').replace(/\\s+/g, ' ').trim()) === ${JSON.stringify(title)}); return d ? d.querySelector(${JSON.stringify('[data-v2-action="' + action + '"]')}) : null })()`
const exprDockFontStep = (title, step) => `(() => { const docks = [...document.querySelectorAll('.v2-dock')].filter(d => d.getClientRects().length); const d = docks.find(x => ((x.querySelector('.v2-toolbar-title')?.innerText || '').replace(/\\s+/g, ' ').trim()) === ${JSON.stringify(title)}); return d ? d.querySelector(${JSON.stringify('[data-v2-font-step="' + step + '"]')}) : null })()`
const exprReaderTitle = title => `(() => { const rs = [...document.querySelectorAll('[data-v2-reader]')].filter(r => r.getClientRects().length); const r = rs.find(x => ((x.querySelector('.v2-title')?.innerText || '').replace(/\\s+/g, ' ').trim()) === ${JSON.stringify(title)}); return r ? r.querySelector('.v2-title') : null })()`
const exprTabClose = (paneIndex, file) => `(() => { const panes = [...document.querySelectorAll('[data-dockkit-pane]')].filter(e => e.getClientRects().length).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left); const pane = panes[${paneIndex}]; if (!pane) return null; const tab = [...pane.querySelectorAll('[role="tab"]')].find(t => (t.innerText || '').replace(/\\s+/g, ' ').trim() === ${JSON.stringify(file)}); return tab ? (tab.querySelector('button[aria-label="关闭"]') || tab.querySelector('button[aria-label="Close"]')) : null })()`
const exprFirstPanelClose = `(() => { const ps = [...document.querySelectorAll('[data-v2-panel]')].filter(p => p.getClientRects().length); return ps[0] ? ps[0].querySelector('.v2-panel-close') : null })()`

/**
 * Click an element found by expression. Uses a real CDP mouse click when the
 * element is actually hittable at its centre (so overlapped/buggy chrome is
 * really unclickable); otherwise records the blocked hit and falls back to a
 * JS click so the instance behavior can still be inspected.
 */
async function clickExpr(cdp, expr, label, { waitMs = 500 } = {}) {
  const target = await cdp.evaluate(`(() => {
    const el = (${expr});
    if (!el) return { ok: false, reason: 'element-not-found' };
    let clickEl = el;
    if (el.closest) { const b = el.closest('button, [role="tab"], [role="button"]'); if (b) clickEl = b; }
    const r = clickEl.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return { ok: false, reason: 'zero-rect', tag: clickEl.tagName };
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    const hitOk = !!(hit && (hit === clickEl || clickEl.contains(hit)));
    return {
      ok: true, x, y, hitOk,
      hitTag: hit ? hit.tagName : null,
      hitCls: hit ? String(hit.className || '').slice(0, 70) : null,
      labelText: clickEl.getAttribute('aria-label') || (clickEl.innerText || '').trim().slice(0, 40),
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    };
  })()`)
  if (!target || !target.ok) {
    run.log.push({ type: 'click', label, ok: false, reason: target ? target.reason : 'evaluate-failed' })
    return target || { ok: false, reason: 'evaluate-failed' }
  }
  let mode = 'real'
  if (target.hitOk) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', buttons: 1, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', buttons: 0, clickCount: 1 })
  } else {
    mode = 'js-fallback'
    await cdp.evaluate(`(() => { const el = (${expr}); if (el) el.click(); return !!el })()`)
  }
  run.log.push({ type: 'click', label, ok: true, mode, hitOk: target.hitOk, hitTag: target.hitTag, hitCls: target.hitCls, labelText: target.labelText, rect: { left: round2(target.rect.left), top: round2(target.rect.top), width: round2(target.rect.width), height: round2(target.rect.height) } })
  await sleep(waitMs)
  return { ...target, mode }
}

async function pressKey(cdp, { key, code, vk, modifiers = 0 }) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
}

async function pressEscape(cdp) {
  await pressKey(cdp, { key: 'Escape', code: 'Escape', vk: 27 })
  await sleep(260)
}

async function pressCtrlF(cdp) {
  await pressKey(cdp, { key: 'f', code: 'KeyF', vk: 70, modifiers: 2 })
  await sleep(200)
}

async function pressSlash(cdp) {
  await pressKey(cdp, { key: '/', code: 'Slash', vk: 191 })
  await sleep(200)
}

async function clickReaderTitle(cdp, title) {
  return clickExpr(cdp, exprReaderTitle(title), `activate-reader-${title}`, { waitMs: 350 })
}

/* ───────────────────────────── waits / setup ───────────────────────────── */

function pageAppReady() {
  const surface = !!document.querySelector('[data-dockkit-surface]')
  const controls = [...document.querySelectorAll('button')].some(b => {
    const r = b.getBoundingClientRect()
    return r.width > 0 && /打开右侧边栏|收起右侧边栏|全屏|退出全屏/.test(b.getAttribute('aria-label') || '')
  })
  return surface || controls
}

async function reloadAndWait(cdp) {
  const load = cdp.once('Page.loadEventFired', 30000).catch(() => null)
  await cdp.send('Page.reload', { ignoreCache: false })
  await load
  await sleep(650)
  const ready = await waitFor(cdp, pageAppReady, [], { timeoutMs: 20000, intervalMs: 200, label: 'app-ready-after-reload' })
  await sleep(350)
  await dismissOverlays(cdp)
  return ready.ok
}

async function readSidebarStorage(cdp) {
  return cdp.evaluate(`(() => Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith(${JSON.stringify(SIDEBAR_KEY_PREFIX)})).map(k => [k, localStorage.getItem(k)])))()`)
}

async function captureStorage(cdp) {
  const sidebar = await readSidebarStorage(cdp)
  const settings = await cdp.evaluate(`localStorage.getItem(${JSON.stringify(SETTINGS_KEY)})`)
  return { settings, sidebar }
}

async function clearSidebarLayout(cdp) {
  return cdp.evaluate(`(() => { const removed = []; for (const k of Object.keys(localStorage)) if (k.startsWith(${JSON.stringify(SIDEBAR_KEY_PREFIX)})) { removed.push(k); localStorage.removeItem(k) } return removed })()`)
}

async function restoreStorage(cdp, saved) {
  await cdp.evaluate(`((saved) => { for (const k of Object.keys(localStorage)) if (k.startsWith(${JSON.stringify(SIDEBAR_KEY_PREFIX)})) localStorage.removeItem(k); for (const [k, v] of Object.entries(saved.sidebar || {})) localStorage.setItem(k, v); if (saved.settings == null) localStorage.removeItem(${JSON.stringify(SETTINGS_KEY)}); else localStorage.setItem(${JSON.stringify(SETTINGS_KEY)}, saved.settings); return true })(${JSON.stringify(saved)})`)
  await reloadAndWait(cdp)
}

/* NB: [data-sidebar-right-panel] also exists (offscreen) while the sidebar is
   closed; only [data-sidebar-right-open="true"] means it is actually open. */
const pageSidebarOpen = () => document.querySelector('[data-sidebar-right-open]')?.getAttribute('data-sidebar-right-open') === 'true'
const pagePanelMode = () => document.querySelector('[data-sidebar-right-panel]')?.getAttribute('data-sidebar-right-panel') || null
const pageVisiblePaneCount = () => [...document.querySelectorAll('[data-dockkit-pane]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).length

async function ensureSidebarOpen(cdp) {
  if (await evalPage(cdp, pageSidebarOpen)) return true
  await waitFor(cdp, () => [...document.querySelectorAll('button')].some(b => { const r = b.getBoundingClientRect(); return b.getAttribute('aria-label') === '打开右侧边栏' && r.width > 0 }), [], { timeoutMs: 8000, label: 'open-sidebar-button' })
  await clickExpr(cdp, exprVisibleLabel('打开右侧边栏'), 'open-right-sidebar', { waitMs: 550 })
  const ok = await waitFor(cdp, pageSidebarOpen, [], { timeoutMs: 8000, label: 'sidebar-open' })
  await sleep(350)
  return ok.ok
}

async function ensureFullscreen(cdp) {
  let mode = await evalPage(cdp, pagePanelMode)
  if (mode === 'fullscreen') return true
  await waitFor(cdp, () => [...document.querySelectorAll('button')].some(b => { const r = b.getBoundingClientRect(); return b.getAttribute('aria-label') === '全屏' && r.width > 0 && r.left >= 0 && r.left < innerWidth }), [], { timeoutMs: 6000, label: 'fullscreen-button' })
  await clickExpr(cdp, exprVisibleLabel('全屏'), 'enter-fullscreen', { waitMs: 550 })
  const ok = await waitFor(cdp, () => document.querySelector('[data-sidebar-right-panel]')?.getAttribute('data-sidebar-right-panel') === 'fullscreen', [], { timeoutMs: 8000, label: 'fullscreen-mode' })
  await sleep(400)
  return ok.ok
}

async function ensureSplit(cdp) {
  if ((await evalPage(cdp, pageVisiblePaneCount)) >= 2) return true
  await clickExpr(cdp, exprVisibleLabel('分栏'), 'split-pane', { waitMs: 650 })
  const ok = await waitFor(cdp, () => [...document.querySelectorAll('[data-dockkit-pane]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).length >= 2, [], { timeoutMs: 8000, label: 'two-panes' })
  await sleep(450)
  return ok.ok
}

/* find/click helpers inside a visible pane (panes sorted left→right) */
const PANE_EXPR = `[...document.querySelectorAll('[data-dockkit-pane]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)`
const FILE_ROW_EXPR = (paneIndex, file) => `(() => { const panes = ${PANE_EXPR}; const pane = panes[${paneIndex}]; if (!pane) return null; return [...pane.querySelectorAll('button')].find(b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (b.innerText || '').replace(/\\s+/g, ' ').trim() === ${JSON.stringify(file)} }) || null })()`
const FILES_ENTRY_EXPR = paneIndex => `(() => { const panes = ${PANE_EXPR}; const pane = panes[${paneIndex}]; if (!pane) return null; const vis = [...pane.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().height > 0); const card = vis.find(b => /工作区文件/.test((b.innerText || '').replace(/\\s+/g, ' ').trim())); if (card) return card; const tabs = [...pane.querySelectorAll('[role="tab"]')].filter(t => t.getBoundingClientRect().width > 0); return tabs.find(t => (t.innerText || '').trim() === '文件') || null })()`
const FILES_TAB_EXPR = paneIndex => `(() => { const panes = ${PANE_EXPR}; const pane = panes[${paneIndex}]; if (!pane) return null; return [...pane.querySelectorAll('[role="tab"]')].find(t => (t.innerText || '').trim() === '文件' && t.getBoundingClientRect().width > 0) || null })()`

const pagePaneHasFileRow = (paneIndex, file) => {
  const panes = [...document.querySelectorAll('[data-dockkit-pane]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
  const pane = panes[paneIndex]
  if (!pane) return false
  return [...pane.querySelectorAll('button')].some(b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (b.innerText || '').replace(/\s+/g, ' ').trim() === file })
}
const pagePaneHasReader = (paneIndex, title) => {
  const panes = [...document.querySelectorAll('[data-dockkit-pane]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
  const pane = panes[paneIndex]
  if (!pane) return false
  return [...pane.querySelectorAll('[data-v2-reader]')].some(r => (r.querySelector('.v2-title')?.innerText || '').trim() === title && r.querySelectorAll('.v2-block').length > 0)
}

async function ensureDocInPane(cdp, paneIndex, file) {
  const title = file.replace(/\.md$/i, '')
  if (await evalPage(cdp, pagePaneHasReader, paneIndex, title)) return { ok: true, already: true }
  let hasRow = await evalPage(cdp, pagePaneHasFileRow, paneIndex, file)
  if (!hasRow) {
    await clickExpr(cdp, FILES_ENTRY_EXPR(paneIndex), `open-files-pane-${paneIndex}`, { waitMs: 650 })
    await waitFor(cdp, pagePaneHasFileRow, [paneIndex, file], { timeoutMs: 8000, label: `file-row-${file}-pane-${paneIndex}` })
    hasRow = await evalPage(cdp, pagePaneHasFileRow, paneIndex, file)
    if (!hasRow) {
      await clickExpr(cdp, FILES_TAB_EXPR(paneIndex), `open-files-tab-${paneIndex}`, { waitMs: 700 })
      await waitFor(cdp, pagePaneHasFileRow, [paneIndex, file], { timeoutMs: 6000, label: `file-row-retry-${file}-pane-${paneIndex}` })
    }
  }
  await clickExpr(cdp, FILE_ROW_EXPR(paneIndex, file), `open-file-${file}-pane-${paneIndex}`, { waitMs: 450 })
  const ok = await waitFor(cdp, pagePaneHasReader, [paneIndex, title], { timeoutMs: 30000, intervalMs: 250, label: `reader-${title}-pane-${paneIndex}` })
  if (!ok.ok) throw new Error(`reader "${title}" did not appear in pane ${paneIndex}`)
  return { ok: true, already: false }
}

async function waitSnapshotStable(cdp, predicate, keyFn, { timeoutMs = 20000, stableMs = 700, intervalMs = 200, label = 'snapshot-stable' } = {}) {
  const started = Date.now()
  let last = null
  let lastKey = null
  let keySince = 0
  while (Date.now() - started < timeoutMs) {
    try { last = await snapshot(cdp) } catch (error) { run.waits.push({ label, ok: false, error: error.message }); await sleep(intervalMs); continue }
    let ok = false
    try { ok = !!predicate(last) } catch { ok = false }
    if (ok) {
      const key = keyFn(last)
      const now = Date.now()
      if (key !== lastKey) { lastKey = key; keySince = now } else if (now - keySince >= stableMs) {
        run.waits.push({ label, ok: true, waitedMs: now - started })
        return { ok: true, snapshot: last }
      }
    } else { lastKey = null; keySince = 0 }
    await sleep(intervalMs)
  }
  run.waits.push({ label, ok: false, waitedMs: Date.now() - started })
  return { ok: false, snapshot: last }
}

const twoPanePredicate = s => {
  const rs = s.readers.filter(r => r.visible)
  const ds = s.docks.filter(d => d.visible)
  const ps = s.progress.filter(p => p.visible)
  const titles = rs.map(r => r.title).sort()
  return s.panes.length >= 2 && titles.length === 2 && titles.includes(EXPECT.left.title) && titles.includes(EXPECT.right.title)
    && rs.every(r => r.blocks > 0) && ds.length >= 2 && ds.every(d => d.box.width > 0) && ps.length >= 2
}
const twoPaneKey = s => JSON.stringify({
  readers: s.readers.filter(r => r.visible).map(r => [r.title, r.scrollerBox, r.blocks]),
  docks: s.docks.filter(d => d.visible).map(d => [d.title, d.box]),
  progress: s.progress.filter(p => p.visible).map(p => p.box),
  panes: s.panes.map(p => p.box),
})
const singlePanePredicate = target => s => {
  const rs = s.readers.filter(r => r.visible)
  const ds = s.docks.filter(d => d.visible)
  const ps = s.progress.filter(p => p.visible)
  return s.panes.length === 1 && rs.length === 1 && rs[0].title === target && rs[0].blocks > 0 && ds.length >= 1 && ds.every(d => d.box.width > 0) && ps.length >= 1
}
const singlePaneKey = s => JSON.stringify({
  readers: s.readers.filter(r => r.visible).map(r => [r.title, r.scrollerBox, r.blocks]),
  docks: s.docks.filter(d => d.visible).map(d => [d.title, d.box]),
  progress: s.progress.filter(p => p.visible).map(p => p.box),
  panes: s.panes.map(p => p.box),
})

async function closeAllPanels(cdp, label) {
  for (let i = 0; i < 6; i++) {
    const n = await evalPage(cdp, () => [...document.querySelectorAll('[data-v2-panel]')].filter(p => p.getClientRects().length).length)
    if (!n) break
    await clickExpr(cdp, exprFirstPanelClose, `${label}-${i}`, { waitMs: 350 })
  }
  await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel]')].filter(p => p.getClientRects().length).length === 0, [], { timeoutMs: 2500, label: `${label}-done` })
  await sleep(280)
}

async function visiblePanelCount(cdp, type = null) {
  return evalPage(cdp, (type) => [...document.querySelectorAll('[data-v2-panel]')].filter(p => {
    const r = p.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && (!type || p.getAttribute('data-v2-panel') === type)
  }).length, type)
}

/* ───────────────────────────── assessment helpers ───────────────────────────── */

const visReaders = s => (s?.readers || []).filter(r => r.visible)
const visDocks = s => (s?.docks || []).filter(d => d.visible)
const visProgress = s => (s?.progress || []).filter(p => p.visible)
const visPanels = s => (s?.panels || []).filter(p => p.visible)
const visPanelsOf = (s, type) => visPanels(s).filter(p => p.type === type)
const readerFor = (s, title) => visReaders(s).find(r => r.title === title) || null
const panelAnchored = (panel, reader) => {
  if (!panel?.box || !reader?.scrollerBox) return { ok: false, deltas: null }
  const sc = reader.scrollerBox
  const b = panel.box
  const deltas = { left: round2(b.left - sc.left), top: round2(b.top - sc.top), rightInset: round2(sc.right - b.right), bottomInset: round2(sc.bottom - b.bottom) }
  const ok = b.width > 100 && b.height > 20 && b.left >= sc.left - TOL && b.right <= sc.right + TOL && b.top >= sc.top + 46 - TOL && b.bottom <= sc.bottom + TOL
  return { ok, deltas }
}
const panelMatchesReader = (panel, reader) => {
  const items = (panel?.outlineItems || []).map(normText)
  const hs = new Set((reader?.headingTexts || []).map(normText))
  const hits = items.filter(t => hs.has(t)).length
  const needed = Math.min(2, hs.size, items.length)
  return { ok: items.length > 0 && hits >= needed, hits, needed, items: items.slice(0, 4) }
}
const overlaps = (a, b, min = 0.5) => {
  if (!a || !b) return false
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return w > min && h > min
}
const dockDeltas = (reader, dock) => {
  const sc = reader?.scrollerBox
  const b = dock?.box
  if (!sc || !b) return null
  return { dLeft: round2(b.left - sc.left), dTop: round2(b.top - sc.top), dWidth: round2(b.width - sc.width), dRightEdge: round2(b.right - sc.right) }
}
const progressDeltas = (reader, p) => {
  const sc = reader?.scrollerBox
  const b = p?.box
  if (!sc || !b) return null
  return { dLeft: round2(b.left - sc.left), dTop: round2(b.top - sc.top), dWidth: round2(b.width - sc.width), dRightEdge: round2(b.right - sc.right) }
}
const fitsReader = (reader, box, tol = TOL) => {
  const sc = reader?.scrollerBox
  if (!sc || !box) return false
  return Math.abs(box.left - sc.left) <= tol && Math.abs(box.top - sc.top) <= tol && Math.abs(box.width - sc.width) <= tol && box.height > 0
}
const dockFits = (reader, dock) => fitsReader(reader, dock?.box)

function readerDockAssoc(s, title) {
  const reader = readerFor(s, title)
  const docks = visDocks(s)
  const titleDocks = docks.filter(d => d.title === title)
  const fitAny = docks.filter(d => dockFits(reader, d))
  const fitTitle = titleDocks.filter(d => dockFits(reader, d))
  const titleDock = titleDocks[0] || null
  const matched = fitTitle.length === 1 && fitAny.length === 1 && fitTitle[0] === fitAny[0] ? fitTitle[0] : null
  return { reader, title, docks, titleDocks, titleDock, fitAny, fitTitle, matched }
}

function readerProgressAssoc(s, title) {
  const reader = readerFor(s, title)
  const sc = reader?.scrollerBox
  const all = visProgress(s)
  const fits = p => !!sc && Math.abs(p.box.left - sc.left) <= TOL && Math.abs(p.box.width - sc.width) <= TOL && p.box.top >= sc.top - TOL && p.box.top <= sc.top + 80 && p.box.height > 0 && p.box.height <= 8
  const matches = all.filter(fits)
  return { reader, all, matches, matched: matches.length === 1 ? matches[0] : null }
}

function paneTokensOwn(el, reader, viewportW) {
  const sc = reader?.scrollerBox
  const t = el?.tokens
  if (!sc || !t) return { ok: false, deltas: null }
  const l = pxNum(t.paneLeft)
  const tp = pxNum(t.paneTop)
  const w = pxNum(t.paneWidth)
  const rr = pxNum(t.paneRight)
  if ([l, tp, w, rr].some(v => v == null)) return { ok: false, deltas: null, reason: 'missing inline pane token', tokens: t }
  const deltas = { left: round2(l - sc.left), top: round2(tp - sc.top), width: round2(w - sc.width), right: round2(rr - (viewportW - sc.right)) }
  const ok = Object.values(deltas).every(v => Math.abs(v) <= TOL)
  return { ok, deltas }
}

const TOKEN_KEYS = ['bg', 'panelBg', 'fg', 'accent']
const sameTokens = (a, b, keys = TOKEN_KEYS) => !!a && !!b && keys.every(k => a[k] === b[k])
const tokenSlice = (t, keys = TOKEN_KEYS) => { const o = {}; for (const k of keys) o[k] = t ? t[k] : null; return o }

function dockActionExpanded(s, title, action) {
  const d = readerDockAssoc(s, title).titleDock
  return d?.actions.find(x => x.action === action)?.expanded ?? null
}
const expandedIs = (s, title, action, expected) => dockActionExpanded(s, title, action) === String(expected)

function panelBelongsTo(s, title, type) {
  const reader = readerFor(s, title)
  const panels = visPanelsOf(s, type)
  const out = []
  for (const p of panels) {
    const anchor = panelAnchored(p, reader)
    const content = type === 'outline' ? panelMatchesReader(p, reader) : null
    out.push({ panel: p, anchor, content, ok: anchor.ok && (!content || content.ok) })
  }
  return { reader, panels, out, ok: out.filter(x => x.ok) }
}

function findOwnedPanel(s, title, type) {
  const { reader, panels, out } = panelBelongsTo(s, title, type)
  const owned = out.filter(x => x.ok)
  return { reader, panels, out, owned: owned.map(x => x.panel), panel: owned.length === 1 ? owned[0].panel : null }
}

/* ───────────────────────────── checks ───────────────────────────── */

class Checks {
  constructor() { this.list = [] }
  add(id, ok, { group = 'misc', severity = 'error', bug = false, expected = null, actual = null } = {}) {
    const item = { id, group, severity, ok: Boolean(ok), bug: Boolean(bug) }
    if (expected !== null) item.expected = expected
    if (actual !== null) item.actual = actual
    this.list.push(item)
    return item.ok
  }
}

function assessReaderDockAndProgress(c, s, title, suffix, { bug = false } = {}) {
  const stage = s ? 'ok' : 'missing-stage'
  const a = readerDockAssoc(s || {}, title)
  const r = a.reader
  const sc = r?.scrollerBox || null
  const titleDock = a.titleDock
  c.add(`dock-title-${suffix}`, !!(r && a.titleDocks.length === 1 && titleDock), {
    group: 'docks',
    expected: { readerTitle: title, matchingDockCount: 1 },
    actual: { stage, reader: r ? { title: r.title, scrollerBox: sc } : null, visibleDockTitles: visDocks(s || {}).map(d => d.title), titleDockCount: a.titleDocks.length },
  })
  c.add(`dock-anchored-${suffix}`, !!a.matched, {
    group: 'docks', bug,
    expected: { rule: `title-matched dock left/top/width within ${TOL}px of own scroller and unique`, scrollerBox: sc },
    actual: { stage, dock: titleDock ? { title: titleDock.title, box: titleDock.box } : null, deltas: dockDeltas(r, titleDock), fitAnyCount: a.fitAny.length, fitTitleCount: a.fitTitle.length, fitAnyDocks: a.fitAny.map(d => ({ title: d.title, box: d.box })) },
  })
  c.add(`dock-unique-fit-${suffix}`, a.fitAny.length === 1 && a.fitTitle.length === 1 && !!a.matched, {
    group: 'docks', bug,
    expected: { fitAnyCount: 1, fitTitleCount: 1 },
    actual: { stage, fitAnyCount: a.fitAny.length, fitAnyTitles: a.fitAny.map(d => d.title), fitTitleCount: a.fitTitle.length },
  })
  if (titleDock) {
    const d = titleDock
    c.add(`dock-visible-${suffix}`, d.visible && d.computed.display !== 'none' && d.computed.visibility === 'visible' && Number(d.computed.opacity) >= 0.99 && d.box.width > 0 && d.box.height > 0 && d.inViewport, {
      group: 'docks',
      expected: { display: '!= none', visibility: 'visible', opacity: '>= 0.99', widthHeight: '> 0', inViewport: true },
      actual: { stage, visible: d.visible, computed: d.computed, box: d.box, inViewport: d.inViewport },
    })
    c.add(`dock-hit-own-${suffix}`, d.centerHit.insideSelf && d.centerHit.dockTitle === title, {
      group: 'docks', bug,
      expected: { hitAt: 'dock centre', hit: 'this dock or descendant' },
      actual: { stage, centerHit: d.centerHit, box: d.box, title: d.title },
    })
    const reqActions = ['outline', 'search', 'theme', 'settings']
    const actionsOk = reqActions.every(act => d.actions.some(x => x.action === act && x.visible))
      && d.fontButtons.some(x => x.step === 'down' && x.visible) && d.fontButtons.some(x => x.step === 'up' && x.visible)
    const themeCurrent = d.actions.find(x => x.action === 'theme')?.themeCurrent ?? null
    const readerFontPx = r ? parseFloat(r.style.fontSize) : null
    c.add(`dock-actions-${suffix}`, actionsOk && themeCurrent === r?.theme && d.fontValue === String(readerFontPx), {
      group: 'docks',
      expected: { actions: reqActions, fontSteps: ['down', 'up'], themeCurrent: r?.theme, fontValue: readerFontPx == null ? null : String(readerFontPx), title: title },
      actual: { stage, actions: d.actions.map(x => ({ action: x.action, visible: x.visible, expanded: x.expanded, themeCurrent: x.themeCurrent })), fontButtons: d.fontButtons.map(x => ({ step: x.step, visible: x.visible })), fontValue: d.fontValue, dockTitle: d.title },
    })
    c.add(`dock-top-hit-${suffix}`, !!(r && r.topHit.isDock && r.topHit.dockTitle === title), {
      group: 'docks', bug,
      expected: { hitAt: 'own reader scroller top-centre', hit: 'own dock' },
      actual: { stage, topHit: r?.topHit || null },
    })
    const viewportW = s?.viewport?.width ?? 1440
    const own = paneTokensOwn(d, r, viewportW)
    c.add(`dock-pane-tokens-${suffix}`, own.ok, {
      group: 'tokens', bug,
      expected: { rule: `inline --v2-pane-left/top/width/right on this portal differ from own scroller by <= ${TOL}px` },
      actual: { stage, deltas: own.deltas, tokens: { ...tokenSlice(d.tokens), paneLeft: d.tokens.paneLeft, paneTop: d.tokens.paneTop, paneWidth: d.tokens.paneWidth, paneRight: d.tokens.paneRight }, scrollerBox: sc, reason: own.reason },
    })
  } else {
    const missing = { stage, reason: 'no visible dock with matching title', visibleDockTitles: visDocks(s || {}).map(d => d.title), reader: r ? { title: r.title, scrollerBox: sc } : null }
    for (const id of [`dock-visible-${suffix}`, `dock-hit-own-${suffix}`, `dock-actions-${suffix}`, `dock-top-hit-${suffix}`, `dock-pane-tokens-${suffix}`]) c.add(id, false, { group: id.startsWith('dock-pane') ? 'tokens' : 'docks', bug, actual: missing })
  }

  const pa = readerProgressAssoc(s || {}, title)
  const p = pa.matched
  c.add(`progress-anchored-${suffix}`, !!p, {
    group: 'progress', bug,
    expected: { scrollerBox: sc, rule: `progress x/width within ${TOL}px of own scroller, top within [scroller.top, scroller.top+80], height 1..8, unique` },
    actual: { stage, matches: pa.matches.map(x => x.box), allProgress: pa.all.map(x => x.box), deltas: progressDeltas(r, pa.matches[0] || null) },
  })
  if (p) {
    c.add(`progress-visible-${suffix}`, p.visible && p.computed.display !== 'none' && p.computed.visibility === 'visible' && Number(p.computed.opacity) >= 0.99 && p.box.width > 0 && p.box.height > 0, {
      group: 'progress',
      expected: { visible: true, widthHeight: '> 0' },
      actual: { stage, box: p.box, computed: p.computed },
    })
    const viewportW = s?.viewport?.width ?? 1440
    const own = paneTokensOwn(p, r, viewportW)
    c.add(`progress-pane-tokens-${suffix}`, own.ok && p.theme === r?.theme && p.tokens.accent === r?.tokens?.accent, {
      group: 'tokens', bug,
      expected: { paneTokensOwn: true, theme: r?.theme, accentMatchesReader: true },
      actual: { stage, deltas: own.deltas, theme: p.theme, tokens: { ...tokenSlice(p.tokens), paneLeft: p.tokens.paneLeft, paneTop: p.tokens.paneTop, paneWidth: p.tokens.paneWidth, paneRight: p.tokens.paneRight }, readerTheme: r?.theme, readerAccent: r?.tokens?.accent, reason: own.reason },
    })
  } else {
    c.add(`progress-visible-${suffix}`, false, { group: 'progress', actual: { stage, reason: 'no unique progress element for this reader', matches: pa.matches.length } })
    c.add(`progress-pane-tokens-${suffix}`, false, { group: 'tokens', bug, actual: { stage, reason: 'no unique progress element for this reader', matches: pa.matches.length } })
  }
  return { a, pa }
}

function assess(stages, meta = {}) {
  const c = new Checks()
  const S = stages || {}
  const st = name => S[name] || null
  const dual = st('dual')
  const present = name => !!st(name)
  const stageNames = Object.keys(S)
  c.add('stages-collected', ['dual', 'outlineBoth', 'escapeBothOutlines', 'settingsBoth', 'themeLeft', 'fontLeft', 'searchLeft', 'searchRight', 'slashRight', 'afterCloseRightTab', 'afterExitFullscreen', 'singleColumn', 'singleOutline'].every(present), {
    group: 'harness',
    expected: { requiredStages: ['dual', 'outlineBoth', 'escapeBothOutlines', 'settingsBoth', 'themeLeft', 'fontLeft', 'searchLeft', 'searchRight', 'slashRight', 'afterCloseRightTab', 'afterExitFullscreen', 'singleColumn', 'singleOutline'] },
    actual: { stageNames },
  })

  /* ── 1. setup + dual-reader geometry / chrome ── */
  {
    const s = dual || {}
    const rs = visReaders(s)
    const left = readerFor(s, EXPECT.left.title)
    const right = readerFor(s, EXPECT.right.title)
    const panesOk = s.panes?.length === 2 && left && right && left.paneId !== right.paneId && left.scrollerBox.left < right.scrollerBox.left
    c.add('setup-two-pane-layout', panesOk, {
      group: 'setup',
      expected: { visiblePanes: 2, readers: [EXPECT.left.title, EXPECT.right.title], leftOfRight: true, distinctPanes: true },
      actual: { panes: s.panes, readers: rs.map(r => ({ title: r.title, paneId: r.paneId, scrollerBox: r.scrollerBox })) },
    })
    c.add('setup-reader-content', !!(left && right && left.blocks >= 5 && right.blocks >= 100 && left.headings >= 3 && right.headings >= 50), {
      group: 'setup',
      expected: { leftBlocks: '>= 5', rightBlocks: '>= 100', leftHeadings: '>= 3', rightHeadings: '>= 50' },
      actual: { left: left ? { blocks: left.blocks, headings: left.headings } : null, right: right ? { blocks: right.blocks, headings: right.headings } : null },
    })
    c.add('html-no-shared-v2-vars', Object.keys(s.html?.v2Props || {}).length === 0 && !s.html?.paneLeft && !s.html?.paneTop && !s.html?.paneWidth && !s.html?.paneRight, {
      group: 'tokens', bug: true,
      expected: { htmlV2Props: {}, paneVarsEmpty: true },
      actual: { htmlV2Props: s.html?.v2Props, htmlInlineStyle: s.html?.inlineStyleText },
    })
    c.add('dual-docks-count', visDocks(s).length === 2 && visProgress(s).length === 2, {
      group: 'docks',
      expected: { visibleDocks: 2, visibleProgress: 2 },
      actual: { visibleDocks: visDocks(s).length, visibleProgress: visProgress(s).length },
    })

    const l = assessReaderDockAndProgress(c, s, EXPECT.left.title, 'left', { bug: true })
    const r = assessReaderDockAndProgress(c, s, EXPECT.right.title, 'right', { bug: true })

    // cross-reader dock ownership / overlap
    const dl = l.a.titleDock
    const dr = r.a.titleDock
    c.add('docks-distinct-owners', !!l.a.matched && !!r.a.matched && dl !== dr, {
      group: 'docks', bug: true,
      expected: { rule: 'each reader uniquely owns one title-matched, geometry-matched dock' },
      actual: { leftOwned: !!l.a.matched, rightOwned: !!r.a.matched, leftDockBox: dl?.box, rightDockBox: dr?.box },
    })
    c.add('docks-no-overlap', !!(dl && dr) && !overlaps(dl.box, dr.box), {
      group: 'docks', bug: true,
      expected: { overlap: false },
      actual: { leftDock: dl ? { title: dl.title, box: dl.box } : null, rightDock: dr ? { title: dr.title, box: dr.box } : null, overlap: !!(dl && dr) && overlaps(dl.box, dr.box) },
    })
    c.add('progress-distinct-owners', !!l.pa.matched && !!r.pa.matched && l.pa.matched !== r.pa.matched, {
      group: 'progress', bug: true,
      expected: { rule: 'each reader uniquely owns one progress element' },
      actual: { leftMatches: l.pa.matches.length, rightMatches: r.pa.matches.length, leftBox: l.pa.matches[0]?.box ?? null, rightBox: r.pa.matches[0]?.box ?? null },
    })
    c.add('progress-no-overlap', l.pa.matches.length === 1 && r.pa.matches.length === 1 && !overlaps(l.pa.matches[0].box, r.pa.matches[0].box), {
      group: 'progress', bug: true,
      expected: { overlap: false },
      actual: { leftBox: l.pa.matches[0]?.box ?? null, rightBox: r.pa.matches[0]?.box ?? null, overlap: l.pa.matches.length === 1 && r.pa.matches.length === 1 ? overlaps(l.pa.matches[0].box, r.pa.matches[0].box) : null },
    })
  }

  /* ── 2. progress value isolation (scroll right reader only) ── */
  {
    const s = st('scrolled')
    const s0 = st('scrollReset')
    const base = dual
    const left = readerFor(s, EXPECT.left.title)
    const right = readerFor(s, EXPECT.right.title)
    const pLeft = readerProgressAssoc(s || {}, EXPECT.left.title)
    const pRight = readerProgressAssoc(s || {}, EXPECT.right.title)
    const pLeft0 = readerProgressAssoc(s0 || {}, EXPECT.left.title)
    const pRight0 = readerProgressAssoc(s0 || {}, EXPECT.right.title)
    const baseRight = readerProgressAssoc(base || {}, EXPECT.right.title)
    const lp = pLeft.matched
    const rp = pRight.matched
    const lp0 = pLeft0.matched
    const rp0 = pRight0.matched
    const rightNow = rp ? Number(rp.ariaValueNow) : NaN
    const leftNow = lp ? Number(lp.ariaValueNow) : NaN
    c.add('progress-value-isolation', !!right && right.scroll.top > 100 && Number.isFinite(rightNow) && rightNow >= 25 && rightNow <= 75 && leftNow === 0 && !!rp && rp.fillTransform !== baseRight.matched?.fillTransform && rp.fillTransform !== 'scaleX(0)' && !!lp && lp.fillTransform === 'scaleX(0)' && Math.abs((left?.scroll.top ?? -1)) === 0, {
      group: 'progress',
      expected: { rightScrollTop: '> 100', rightProgress: '25..75', leftProgress: 0, rightFillChangedOnly: true },
      actual: { rightScroll: right?.scroll || null, leftScroll: left?.scroll || null, rightProgress: rp ? { box: rp.box, now: rp.ariaValueNow, fill: rp.fillTransform } : null, leftProgress: lp ? { box: lp.box, now: lp.ariaValueNow, fill: lp.fillTransform } : null, beforeRightFill: baseRight.matched?.fillTransform ?? null },
    })
    c.add('progress-value-reset', !!(s0 && lp0 && rp0) && Number(lp0.ariaValueNow) === 0 && Number(rp0.ariaValueNow) === 0 && rp0.fillTransform === 'scaleX(0)', {
      group: 'progress',
      expected: { afterScrollReset: { left: 0, right: 0 } },
      actual: s0 ? { left: lp0?.ariaValueNow ?? null, right: rp0?.ariaValueNow ?? null, leftFill: lp0?.fillTransform ?? null, rightFill: rp0?.fillTransform ?? null } : null,
    })
    c.add('progress-anchored-while-scrolled', !!lp && !!rp && focusedAnchoredOk(s, EXPECT.left.title) && focusedAnchoredOk(s, EXPECT.right.title) && focusedAnchoredOk(s0, EXPECT.left.title) && focusedAnchoredOk(s0, EXPECT.right.title), {
      group: 'progress',
      expected: { anchored: ['scrolled', 'scrollReset'] },
      actual: { scrolled: { left: !!lp, right: !!rp }, afterReset: s0 ? { left: focusedAnchoredOk(s0, EXPECT.left.title), right: focusedAnchoredOk(s0, EXPECT.right.title) } : null },
    })
  }

  /* ── 3. outline panels incl. focus-routed Escape ── */
  {
    const s = st('outlineLeft') || {}
    const left = readerFor(s, EXPECT.left.title)
    const panels = visPanelsOf(s, 'outline')
    const own = findOwnedPanel(s, EXPECT.left.title, 'outline')
    const rightDockExp = expandedIs(s, EXPECT.right.title, 'outline', false)
    c.add('outline-left-open', panels.length === 1 && !!own.panel && expandedIs(s, EXPECT.left.title, 'outline', true) && rightDockExp && !!left, {
      group: 'panel-outline', bug: true,
      expected: { outlinePanels: 1, leftDockExpanded: true, rightDockExpanded: false, panelAnchoredInLeftPane: true, base64ContentMatchesLeft: true },
      actual: { outlinePanelCount: panels.length, panels: panels.map(p => ({ box: p.box, theme: p.theme, title: p.title })), ownedPanels: own.owned.length, leftDockExpanded: dockActionExpanded(s, EXPECT.left.title, 'outline'), rightDockExpanded: dockActionExpanded(s, EXPECT.right.title, 'outline'), anchorDeltas: left ? panels.map(p => panelAnchored(p, left).deltas) : null },
    })
    c.add('outline-left-focus-in-panel', panels.length === 1 && panels[0].focused === true, {
      group: 'panel-outline',
      expected: { focusedPanel: 'the opened left outline panel' },
      actual: { focusedPanels: panels.filter(p => p.focused).length, active: s.active },
    })

    const s1 = st('escapeLeftOutline') || {}
    c.add('outline-left-escape-closes', visPanelsOf(s1, 'outline').length === 0 && expandedIs(s1, EXPECT.left.title, 'outline', false) && expandedIs(s1, EXPECT.right.title, 'outline', false), {
      group: 'keyboard',
      expected: { panelsAfterEscape: 0, leftDockExpanded: false, rightDockExpanded: false },
      actual: { outlinePanels: visPanelsOf(s1, 'outline').length, leftDockExpanded: dockActionExpanded(s1, EXPECT.left.title, 'outline'), rightDockExpanded: dockActionExpanded(s1, EXPECT.right.title, 'outline') },
    })
    c.add('outline-left-escape-focus-returns', s1.active?.inDock === true && s1.active?.dockTitle === EXPECT.left.title && s1.active?.action === 'outline', {
      group: 'keyboard',
      expected: { focus: { inDock: true, dockTitle: EXPECT.left.title, action: 'outline' } },
      actual: { active: s1.active || null },
    })

    const s2 = st('outlineRightOnly') || {}
    const r2 = readerFor(s2, EXPECT.right.title)
    const own2 = findOwnedPanel(s2, EXPECT.right.title, 'outline')
    c.add('outline-right-open', visPanelsOf(s2, 'outline').length === 1 && !!own2.panel && expandedIs(s2, EXPECT.right.title, 'outline', true) && expandedIs(s2, EXPECT.left.title, 'outline', false), {
      group: 'panel-outline', bug: true,
      expected: { outlinePanels: 1, rightDockExpanded: true, leftDockExpanded: false, panelAnchoredInRightPane: true, contentMatchesRight: true },
      actual: { outlinePanelCount: visPanelsOf(s2, 'outline').length, ownedPanels: own2.owned.length, rightDockExpanded: dockActionExpanded(s2, EXPECT.right.title, 'outline'), leftDockExpanded: dockActionExpanded(s2, EXPECT.left.title, 'outline'), anchorDeltas: r2 ? visPanelsOf(s2, 'outline').map(p => panelAnchored(p, r2).deltas) : null },
    })

    const s3 = st('escapeRightOutline') || {}
    c.add('outline-right-escape-closes', visPanelsOf(s3, 'outline').length === 0 && expandedIs(s3, EXPECT.right.title, 'outline', false) && expandedIs(s3, EXPECT.left.title, 'outline', false), {
      group: 'keyboard',
      expected: { panelsAfterEscape: 0 },
      actual: { outlinePanels: visPanelsOf(s3, 'outline').length, active: s3.active },
    })
    c.add('outline-right-escape-focus-returns', s3.active?.inDock === true && s3.active?.dockTitle === EXPECT.right.title && s3.active?.action === 'outline', {
      group: 'keyboard',
      expected: { focus: { inDock: true, dockTitle: EXPECT.right.title, action: 'outline' } },
      actual: { active: s3.active || null },
    })

    const s4 = st('outlineBoth') || {}
    const ownL = findOwnedPanel(s4, EXPECT.left.title, 'outline')
    const ownR = findOwnedPanel(s4, EXPECT.right.title, 'outline')
    const outlinePanels4 = visPanelsOf(s4, 'outline')
    const pL = ownL.owned[0] || null
    const pR = ownR.owned[0] || null
    c.add('outline-both-open', outlinePanels4.length === 2 && !!pL && !!pR && pL !== pR && !overlaps(pL.box, pR.box) && expandedIs(s4, EXPECT.left.title, 'outline', true) && expandedIs(s4, EXPECT.right.title, 'outline', true), {
      group: 'panel-outline', bug: true,
      expected: { outlinePanels: 2, oneOwnedPerPane: true, nonOverlapping: true, bothDocksExpanded: true },
      actual: { outlinePanelCount: outlinePanels4.length, panels: outlinePanels4.map(p => ({ box: p.box, theme: p.theme, title: p.title, focused: p.focused })), leftOwned: ownL.owned.length, rightOwned: ownR.owned.length, overlap: pL && pR ? overlaps(pL.box, pR.box) : null },
    })
    c.add('outline-both-panel-themes', !!pL && !!pR && pL.theme === readerFor(s4, EXPECT.left.title)?.theme && pR.theme === readerFor(s4, EXPECT.right.title)?.theme && panelMatchesReader(pL, ownL.reader).ok && panelMatchesReader(pR, ownR.reader).ok, {
      group: 'panel-outline',
      expected: { leftPanelTheme: readerFor(s4, EXPECT.left.title)?.theme, rightPanelTheme: readerFor(s4, EXPECT.right.title)?.theme, contentsMatch: true },
      actual: { left: pL ? { box: pL.box, theme: pL.theme, content: panelMatchesReader(pL, ownL.reader) } : null, right: pR ? { box: pR.box, theme: pR.theme, content: panelMatchesReader(pR, ownR.reader) } : null },
    })
    c.add('outline-both-focus-in-right-panel', outlinePanels4.length === 2 && outlinePanels4.some(p => p.focused && p.box.left >= (readerFor(s4, EXPECT.right.title)?.scrollerBox.left ?? Infinity) - TOL), {
      group: 'keyboard',
      expected: { focusedPanel: 'right outline panel (just opened)' },
      actual: { focusedPanels: outlinePanels4.filter(p => p.focused).map(p => p.box), active: s4.active },
    })

    const s5 = st('escapeBothOutlines') || {}
    const remain = visPanelsOf(s5, 'outline')
    const ownRemain = findOwnedPanel(s5, EXPECT.left.title, 'outline')
    c.add('outline-both-escape-closes-focused-only', remain.length === 1 && !!ownRemain.panel && expandedIs(s5, EXPECT.left.title, 'outline', true) && expandedIs(s5, EXPECT.right.title, 'outline', false), {
      group: 'keyboard',
      expected: { afterOneEscape: { rightPanelClosed: true, leftPanelStillOpen: true }, expanded: { left: true, right: false } },
      actual: { remainingPanels: remain.map(p => ({ box: p.box, title: p.title })), leftOwnedRemaining: ownRemain.owned.length, expanded: { left: dockActionExpanded(s5, EXPECT.left.title, 'outline'), right: dockActionExpanded(s5, EXPECT.right.title, 'outline') } },
    })
    c.add('outline-both-escape-focus-returns-right', s5.active?.inDock === true && s5.active?.dockTitle === EXPECT.right.title && s5.active?.action === 'outline', {
      group: 'keyboard',
      expected: { focus: { inDock: true, dockTitle: EXPECT.right.title, action: 'outline' } },
      actual: { active: s5.active || null },
    })

    const s6 = st('outlineAfterClose') || {}
    c.add('outline-panel-close-button', visPanels(s6).length === 0 && expandedIs(s6, EXPECT.left.title, 'outline', false) && expandedIs(s6, EXPECT.right.title, 'outline', false), {
      group: 'panel-outline',
      expected: { visiblePanels: 0, bothOutlineButtonsCollapsed: true },
      actual: { visiblePanels: visPanels(s6).length, expanded: { left: dockActionExpanded(s6, EXPECT.left.title, 'outline'), right: dockActionExpanded(s6, EXPECT.right.title, 'outline') } },
    })
    c.add('outline-docks-still-anchored', !!s6 && bothDocksAnchored(s6, [EXPECT.left.title, EXPECT.right.title]), {
      group: 'panel-outline',
      expected: { bothDocksAnchored: true },
      actual: s6 ? summarizeAssoc(s6, [EXPECT.left.title, EXPECT.right.title]) : null,
    })
  }

  /* ── 4. settings panels incl. focus-routed Escape ── */
  {
    const s = st('settingsLeft') || {}
    const panels = visPanelsOf(s, 'settings')
    const own = findOwnedPanel(s, EXPECT.left.title, 'settings')
    const left = readerFor(s, EXPECT.left.title)
    c.add('settings-left-open', panels.length === 1 && !!own.panel && expandedIs(s, EXPECT.left.title, 'settings', true) && expandedIs(s, EXPECT.right.title, 'settings', false) && own.panel.activeTheme === left?.theme && own.panel.fontSizeValue === left?.style.fontSize, {
      group: 'panel-settings', bug: true,
      expected: { settingsPanels: 1, leftDockExpanded: true, rightDockExpanded: false, panelInLeftPane: true, activeTheme: left?.theme, fontSizeValue: left?.style.fontSize },
      actual: { settingsPanelCount: panels.length, panels: panels.map(p => ({ box: p.box, activeTheme: p.activeTheme, fontSizeValue: p.fontSizeValue, theme: p.theme })), ownedPanels: own.owned.length, leftDockExpanded: dockActionExpanded(s, EXPECT.left.title, 'settings'), rightDockExpanded: dockActionExpanded(s, EXPECT.right.title, 'settings') },
    })

    const s2 = st('settingsBoth') || {}
    const ownL = findOwnedPanel(s2, EXPECT.left.title, 'settings')
    const ownR = findOwnedPanel(s2, EXPECT.right.title, 'settings')
    const panels2 = visPanelsOf(s2, 'settings')
    const pL = ownL.owned[0] || null
    const pR = ownR.owned[0] || null
    const l2 = readerFor(s2, EXPECT.left.title)
    const r2 = readerFor(s2, EXPECT.right.title)
    c.add('settings-both-open', panels2.length === 2 && !!pL && !!pR && pL !== pR && !overlaps(pL.box, pR.box) && expandedIs(s2, EXPECT.left.title, 'settings', true) && expandedIs(s2, EXPECT.right.title, 'settings', true), {
      group: 'panel-settings', bug: true,
      expected: { settingsPanels: 2, oneOwnedPerPane: true, nonOverlapping: true, bothDocksExpanded: true },
      actual: { settingsPanelCount: panels2.length, panels: panels2.map(p => ({ box: p.box, activeTheme: p.activeTheme, fontSizeValue: p.fontSizeValue, focused: p.focused })), leftOwned: ownL.owned.length, rightOwned: ownR.owned.length, overlap: pL && pR ? overlaps(pL.box, pR.box) : null },
    })
    c.add('settings-both-panel-state', !!pL && !!pR && pL.activeTheme === l2?.theme && pL.fontSizeValue === l2?.style.fontSize && pR.activeTheme === r2?.theme && pR.fontSizeValue === r2?.style.fontSize && pL.theme === l2?.theme && pR.theme === r2?.theme, {
      group: 'panel-settings',
      expected: { leftActiveTheme: l2?.theme, leftFont: l2?.style.fontSize, rightActiveTheme: r2?.theme, rightFont: r2?.style.fontSize },
      actual: { left: pL ? { activeTheme: pL.activeTheme, fontSizeValue: pL.fontSizeValue, theme: pL.theme } : null, right: pR ? { activeTheme: pR.activeTheme, fontSizeValue: pR.fontSizeValue, theme: pR.theme } : null },
    })
    c.add('settings-both-focus-in-right-panel', panels2.length === 2 && panels2.some(p => p.focused && p.box.left >= (r2?.scrollerBox.left ?? Infinity) - TOL), {
      group: 'keyboard',
      expected: { focusedPanel: 'right settings panel (just opened)' },
      actual: { focusedPanels: panels2.filter(p => p.focused).map(p => p.box), active: s2.active },
    })

    const s3 = st('escapeSettings') || {}
    const remain = visPanelsOf(s3, 'settings')
    const ownRemain = findOwnedPanel(s3, EXPECT.left.title, 'settings')
    c.add('settings-both-escape-closes-focused-only', remain.length === 1 && !!ownRemain.panel && expandedIs(s3, EXPECT.left.title, 'settings', true) && expandedIs(s3, EXPECT.right.title, 'settings', false), {
      group: 'keyboard',
      expected: { afterOneEscape: { rightPanelClosed: true, leftPanelStillOpen: true }, expanded: { left: true, right: false } },
      actual: { remainingPanels: remain.map(p => ({ box: p.box, activeTheme: p.activeTheme })), leftOwnedRemaining: ownRemain.owned.length, expanded: { left: dockActionExpanded(s3, EXPECT.left.title, 'settings'), right: dockActionExpanded(s3, EXPECT.right.title, 'settings') } },
    })
    c.add('settings-escape-focus-returns-right', s3.active?.inDock === true && s3.active?.dockTitle === EXPECT.right.title && s3.active?.action === 'settings', {
      group: 'keyboard',
      expected: { focus: { inDock: true, dockTitle: EXPECT.right.title, action: 'settings' } },
      actual: { active: s3.active || null },
    })

    const s4 = st('settingsAfterClose') || {}
    c.add('settings-panel-close-button', visPanels(s4).length === 0 && expandedIs(s4, EXPECT.left.title, 'settings', false) && expandedIs(s4, EXPECT.right.title, 'settings', false), {
      group: 'panel-settings',
      expected: { visiblePanels: 0, bothSettingsButtonsCollapsed: true },
      actual: { visiblePanels: visPanels(s4).length, expanded: { left: dockActionExpanded(s4, EXPECT.left.title, 'settings'), right: dockActionExpanded(s4, EXPECT.right.title, 'settings') } },
    })
  }

  /* ── 5. theme + font isolation ── */
  {
    const base = st('themeBase') || {}
    const th = st('themeLeft') || {}
    const fo = st('fontLeft') || {}
    const closed = st('settingsClosedAfterTheme') || {}
    const lb = readerFor(base, EXPECT.left.title)
    const rb = readerFor(base, EXPECT.right.title)
    const lt = readerFor(th, EXPECT.left.title)
    const rt = readerFor(th, EXPECT.right.title)
    const lf = readerFor(fo, EXPECT.left.title)
    const rf = readerFor(fo, EXPECT.right.title)
    const dlb = readerDockAssoc(base, EXPECT.left.title).titleDock
    const drb = readerDockAssoc(base, EXPECT.right.title).titleDock
    const dlt = readerDockAssoc(th, EXPECT.left.title).titleDock
    const drt = readerDockAssoc(th, EXPECT.right.title).titleDock
    const plb = findOwnedPanel(base, EXPECT.left.title, 'settings').panel
    const prb = findOwnedPanel(base, EXPECT.right.title, 'settings').panel
    const plt = findOwnedPanel(th, EXPECT.left.title, 'settings').panel
    const prt = findOwnedPanel(th, EXPECT.right.title, 'settings').panel
    const glb = readerProgressAssoc(base, EXPECT.left.title).matched
    const grb = readerProgressAssoc(base, EXPECT.right.title).matched
    const glt = readerProgressAssoc(th, EXPECT.left.title).matched
    const grt = readerProgressAssoc(th, EXPECT.right.title).matched
    const nextTheme = NEXT_THEME[lb?.theme]
    const baseLeftFontPx = parseFloat(lb?.style.fontSize || 'NaN')
    const baseRightFontPx = parseFloat(rb?.style.fontSize || 'NaN')

    c.add('theme-cycle-expected', !!lb && !!lt && lt.theme === nextTheme, {
      group: 'theme',
      expected: { from: lb?.theme, to: nextTheme },
      actual: { before: lb?.theme ?? null, after: lt?.theme ?? null },
    })
    c.add('theme-own-applied', !!lt && lt.theme === nextTheme && dlt?.theme === nextTheme && glt?.theme === nextTheme && plt?.theme === nextTheme && plt?.activeTheme === nextTheme && lt.style.color !== lb?.style.color && dlt?.computed.backgroundColor !== dlb?.computed.backgroundColor && plt?.computed.backgroundColor !== plb?.computed.backgroundColor, {
      group: 'theme', bug: true,
      expected: { readerTheme: nextTheme, dockTheme: nextTheme, progressTheme: nextTheme, settingsPanelTheme: nextTheme, activeThemeCard: nextTheme, renderedColorsChanged: true },
      actual: { reader: lt ? { theme: lt.theme, color: lt.style.color } : null, dock: dlt ? { theme: dlt.theme, bg: dlt.computed.backgroundColor } : null, progress: glt ? { theme: glt.theme } : null, panel: plt ? { theme: plt.theme, activeTheme: plt.activeTheme, bg: plt.computed.backgroundColor } : null, before: { readerTheme: lb?.theme, readerColor: lb?.style.color, dockTheme: dlb?.theme, dockBg: dlb?.computed.backgroundColor, panelTheme: plb?.theme, panelBg: plb?.computed.backgroundColor, panelActiveTheme: plb?.activeTheme } },
    })
    c.add('theme-tokens-scoped', sameTokens(lt?.tokens, dlt?.tokens) && sameTokens(lt?.tokens, glt?.tokens) && sameTokens(lt?.tokens, plt?.tokens) && sameTokens(rt?.tokens, drt?.tokens) && sameTokens(rt?.tokens, grt?.tokens) && sameTokens(rt?.tokens, prt?.tokens) && !sameTokens(lt?.tokens, rt?.tokens, ['bg', 'panelBg', 'accent']) && !sameTokens(lt?.tokens, lb?.tokens, ['bg', 'accent']), {
      group: 'theme', bug: true,
      expected: { rule: 'reader/dock/progress/panel of one instance share identical theme tokens; right keeps old tokens; left differs from before' },
      actual: { left: { reader: tokenSlice(lt?.tokens), dock: tokenSlice(dlt?.tokens), progress: tokenSlice(glt?.tokens), panel: tokenSlice(plt?.tokens) }, right: { reader: tokenSlice(rt?.tokens), dock: tokenSlice(drt?.tokens), progress: tokenSlice(grt?.tokens), panel: tokenSlice(prt?.tokens) }, before: { left: tokenSlice(lb?.tokens), right: tokenSlice(rb?.tokens) } },
    })
    c.add('theme-isolated-other', !!rt && rt.theme === rb?.theme && drt?.theme === drb?.theme && grt?.theme === grb?.theme && prt?.theme === prb?.theme && prt?.activeTheme === prb?.activeTheme && rt.style.color === rb?.style.color && drt?.computed.backgroundColor === drb?.computed.backgroundColor && rt.style.fontSize === rb?.style.fontSize && drt?.fontValue === drb?.fontValue && prt?.fontSizeValue === prb?.fontSizeValue, {
      group: 'theme', bug: true,
      expected: { rightReaderTheme: rb?.theme, rightReaderColor: rb?.style.color, rightDockBg: drb?.computed.backgroundColor, rightPanelActiveTheme: prb?.activeTheme, rightFontSize: rb?.style.fontSize },
      actual: { right: { readerTheme: rt?.theme, readerColor: rt?.style.color, readerFont: rt?.style.fontSize, dockTheme: drt?.theme, dockBg: drt?.computed.backgroundColor, dockFontValue: drt?.fontValue, progressTheme: grt?.theme, panelTheme: prt?.theme, panelActiveTheme: prt?.activeTheme, panelFontValue: prt?.fontSizeValue }, before: { readerTheme: rb?.theme, readerColor: rb?.style.color, readerFont: rb?.style.fontSize, dockTheme: drb?.theme, dockBg: drb?.computed.backgroundColor, dockFontValue: drb?.fontValue, progressTheme: grb?.theme, panelTheme: prb?.theme, panelActiveTheme: prb?.activeTheme, panelFontValue: prb?.fontSizeValue } },
    })
    c.add('theme-pane-tokens-intact', [dlt, glt, plt].every(el => !!el && paneTokensOwn(el, lt, th.viewport.width).ok) && [drt, grt, prt].every(el => !!el && paneTokensOwn(el, rt, th.viewport.width).ok), {
      group: 'theme',
      expected: { rule: 'theme switch changes colors only; pane anchors stay owned' },
      actual: { left: { dock: paneTokensOwn(dlt, lt, th.viewport.width), progress: paneTokensOwn(glt, lt, th.viewport.width), panel: paneTokensOwn(plt, lt, th.viewport.width) }, right: { dock: paneTokensOwn(drt, rt, th.viewport.width), progress: paneTokensOwn(grt, rt, th.viewport.width), panel: paneTokensOwn(prt, rt, th.viewport.width) } },
    })

    const expectedLeftFontPx = baseLeftFontPx + 1
    c.add('font-changed-own', !!lf && lf.style.fontSize === `${expectedLeftFontPx}px` && readerDockAssoc(fo, EXPECT.left.title).titleDock?.fontValue === String(expectedLeftFontPx) && findOwnedPanel(fo, EXPECT.left.title, 'settings').panel?.fontSizeValue === `${expectedLeftFontPx}px` && lf.theme === nextTheme, {
      group: 'settings-isolation',
      expected: { leftFontSize: `${expectedLeftFontPx}px`, leftDockFontValue: String(expectedLeftFontPx), leftPanelFontValue: `${expectedLeftFontPx}px`, leftTheme: nextTheme },
      actual: { readerFont: lf?.style.fontSize ?? null, dockFontValue: readerDockAssoc(fo, EXPECT.left.title).titleDock?.fontValue ?? null, panelFontValue: findOwnedPanel(fo, EXPECT.left.title, 'settings').panel?.fontSizeValue ?? null, readerTheme: lf?.theme ?? null, before: baseLeftFontPx },
    })
    c.add('font-isolated-other', !!rf && rf.style.fontSize === `${baseRightFontPx}px` && readerDockAssoc(fo, EXPECT.right.title).titleDock?.fontValue === String(baseRightFontPx) && findOwnedPanel(fo, EXPECT.right.title, 'settings').panel?.fontSizeValue === `${baseRightFontPx}px` && rf.theme === rb?.theme, {
      group: 'settings-isolation',
      expected: { rightFontSize: `${baseRightFontPx}px`, rightDockFontValue: String(baseRightFontPx), rightPanelFontValue: `${baseRightFontPx}px`, rightTheme: rb?.theme },
      actual: { readerFont: rf?.style.fontSize ?? null, dockFontValue: readerDockAssoc(fo, EXPECT.right.title).titleDock?.fontValue ?? null, panelFontValue: findOwnedPanel(fo, EXPECT.right.title, 'settings').panel?.fontSizeValue ?? null, readerTheme: rf?.theme ?? null, before: baseRightFontPx },
    })
    c.add('settings-closed-after-theme', visPanels(closed).length === 0 && expandedIs(closed, EXPECT.left.title, 'settings', false) && expandedIs(closed, EXPECT.right.title, 'settings', false) && readerFor(closed, EXPECT.left.title)?.theme === nextTheme && readerFor(closed, EXPECT.right.title)?.theme === rb?.theme && bothDocksAnchored(closed, [EXPECT.left.title, EXPECT.right.title]), {
      group: 'settings-isolation',
      expected: { panels: 0, leftTheme: nextTheme, rightTheme: rb?.theme, bothDocksAnchored: true },
      actual: closed ? { panels: visPanels(closed).length, leftTheme: readerFor(closed, EXPECT.left.title)?.theme ?? null, rightTheme: readerFor(closed, EXPECT.right.title)?.theme ?? null, assoc: summarizeAssoc(closed, [EXPECT.left.title, EXPECT.right.title]) } : null,
    })
  }

  /* ── 6. Ctrl+F / "/" routed to the focused/current instance ── */
  {
    const sl = st('searchLeft') || {}
    const ownL = findOwnedPanel(sl, EXPECT.left.title, 'search')
    const pl = ownL.panel
    c.add('search-left-ctrl-f', visPanelsOf(sl, 'search').length === 1 && !!pl && expandedIs(sl, EXPECT.left.title, 'search', true) && expandedIs(sl, EXPECT.right.title, 'search', false) && pl.focused === true && pl.hasSearchInput === true, {
      group: 'keyboard',
      expected: { searchPanels: 1, leftSearchExpanded: true, rightSearchExpanded: false, panelInLeftPane: true, inputFocused: true },
      actual: { searchPanels: visPanelsOf(sl, 'search').length, ownedLeft: ownL.owned.length, expanded: { left: dockActionExpanded(sl, EXPECT.left.title, 'search'), right: dockActionExpanded(sl, EXPECT.right.title, 'search') }, panels: visPanelsOf(sl, 'search').map(p => ({ box: p.box, focused: p.focused, hasSearchInput: p.hasSearchInput, theme: p.theme })), active: sl.active },
    })
    c.add('search-left-escape-closes', visPanelsOf(st('escapeSearchLeft'), 'search').length === 0 && expandedIs(st('escapeSearchLeft'), EXPECT.left.title, 'search', false), {
      group: 'keyboard',
      expected: { searchPanelsAfterEscape: 0 },
      actual: { searchPanels: visPanelsOf(st('escapeSearchLeft'), 'search').length, expanded: dockActionExpanded(st('escapeSearchLeft'), EXPECT.left.title, 'search') },
    })
    c.add('search-left-escape-focus-returns', st('escapeSearchLeft')?.active?.inDock === true && st('escapeSearchLeft')?.active?.dockTitle === EXPECT.left.title && st('escapeSearchLeft')?.active?.action === 'search', {
      group: 'keyboard',
      expected: { focus: { inDock: true, dockTitle: EXPECT.left.title, action: 'search' } },
      actual: { active: st('escapeSearchLeft')?.active || null },
    })

    const sr = st('searchRight') || {}
    const ownR = findOwnedPanel(sr, EXPECT.right.title, 'search')
    const pr = ownR.panel
    c.add('search-right-ctrl-f', visPanelsOf(sr, 'search').length === 1 && !!pr && expandedIs(sr, EXPECT.right.title, 'search', true) && expandedIs(sr, EXPECT.left.title, 'search', false) && pr.focused === true && pr.hasSearchInput === true, {
      group: 'keyboard',
      expected: { searchPanels: 1, rightSearchExpanded: true, leftSearchExpanded: false, panelInRightPane: true, inputFocused: true },
      actual: { searchPanels: visPanelsOf(sr, 'search').length, ownedRight: ownR.owned.length, expanded: { left: dockActionExpanded(sr, EXPECT.left.title, 'search'), right: dockActionExpanded(sr, EXPECT.right.title, 'search') }, panels: visPanelsOf(sr, 'search').map(p => ({ box: p.box, focused: p.focused, hasSearchInput: p.hasSearchInput, theme: p.theme })), active: sr.active },
    })
    c.add('search-right-escape-closes', visPanelsOf(st('escapeSearchRight'), 'search').length === 0 && expandedIs(st('escapeSearchRight'), EXPECT.right.title, 'search', false), {
      group: 'keyboard',
      expected: { searchPanelsAfterEscape: 0 },
      actual: { searchPanels: visPanelsOf(st('escapeSearchRight'), 'search').length },
    })
    c.add('search-right-escape-focus-returns', st('escapeSearchRight')?.active?.inDock === true && st('escapeSearchRight')?.active?.dockTitle === EXPECT.right.title && st('escapeSearchRight')?.active?.action === 'search', {
      group: 'keyboard',
      expected: { focus: { inDock: true, dockTitle: EXPECT.right.title, action: 'search' } },
      actual: { active: st('escapeSearchRight')?.active || null },
    })

    const sr2 = st('slashRight') || {}
    const ownR2 = findOwnedPanel(sr2, EXPECT.right.title, 'search')
    c.add('slash-right-opens-own-search', visPanelsOf(sr2, 'search').length === 1 && !!ownR2.panel && expandedIs(sr2, EXPECT.right.title, 'search', true) && expandedIs(sr2, EXPECT.left.title, 'search', false) && ownR2.panel.focused === true, {
      group: 'keyboard',
      expected: { searchPanels: 1, rightSearchExpanded: true, leftSearchExpanded: false, panelInRightPane: true, inputFocused: true },
      actual: { searchPanels: visPanelsOf(sr2, 'search').length, ownedRight: ownR2.owned.length, expanded: { left: dockActionExpanded(sr2, EXPECT.left.title, 'search'), right: dockActionExpanded(sr2, EXPECT.right.title, 'search') }, panels: visPanelsOf(sr2, 'search').map(p => ({ box: p.box, focused: p.focused })), active: sr2.active },
    })
    c.add('slash-right-escape-focus-returns', visPanelsOf(st('escapeSlashRight'), 'search').length === 0 && st('escapeSlashRight')?.active?.inDock === true && st('escapeSlashRight')?.active?.dockTitle === EXPECT.right.title && st('escapeSlashRight')?.active?.action === 'search', {
      group: 'keyboard',
      expected: { searchPanelsAfterEscape: 0, focus: { inDock: true, dockTitle: EXPECT.right.title, action: 'search' } },
      actual: { searchPanels: visPanelsOf(st('escapeSlashRight'), 'search').length, active: st('escapeSlashRight')?.active || null },
    })
    c.add('search-docks-anchored-while-open', bothDocksAnchored(sl, [EXPECT.left.title, EXPECT.right.title]) && bothDocksAnchored(sr, [EXPECT.left.title, EXPECT.right.title]) && bothDocksAnchored(sr2, [EXPECT.left.title, EXPECT.right.title]), {
      group: 'keyboard',
      expected: { docksAnchored: ['searchLeft', 'searchRight', 'slashRight'] },
      actual: { searchLeft: summarizeAssoc(sl, [EXPECT.left.title, EXPECT.right.title]), searchRight: summarizeAssoc(sr, [EXPECT.left.title, EXPECT.right.title]) },
    })
  }

  /* ── 7. close one tab / exit fullscreen / single-column regression ── */
  {
    const fo = st('fontLeft') || {}
    const s = st('afterCloseRightTab') || {}
    const rs = visReaders(s)
    const ds = visDocks(s)
    const ps = visProgress(s)
    c.add('close-right-tab-removes-only-right-reader', rs.length === 1 && rs[0].title === EXPECT.left.title && ds.length === 1 && ds[0].title === EXPECT.left.title && ps.length === 1 && visPanels(s).length === 0 && Object.keys(s.html?.v2Props || {}).length === 0, {
      group: 'lifecycle',
      expected: { readers: [EXPECT.left.title], docks: [EXPECT.left.title], progress: 1, panels: 0, htmlV2Props: {} },
      actual: { readerTitles: rs.map(r => r.title), dockTitles: ds.map(d => d.title), progressCount: ps.length, panels: visPanels(s).length, htmlV2Props: s.html?.v2Props },
    })
    assessReaderDockAndProgress(c, s, EXPECT.left.title, 'after-close-tab', { bug: true })
    c.add('close-right-tab-remaining-anchored', bothDocksAnchored(s, [EXPECT.left.title]), {
      group: 'lifecycle',
      expected: { remainingDockAnchored: true, remainingProgressAnchored: true },
      actual: summarizeAssoc(s, [EXPECT.left.title]),
    })

    const e = st('afterExitFullscreen') || {}
    const er = visReaders(e)
    const ed = visDocks(e)
    const ep = visProgress(e)
    const eReader = readerFor(e, EXPECT.left.title)
    const eDock = readerDockAssoc(e, EXPECT.left.title)
    const fullReader = readerFor(s, EXPECT.left.title)
    const shrunk = !!(eReader && fullReader && eReader.scrollerBox.width < fullReader.scrollerBox.width - 100 && Math.abs(eReader.scrollerBox.left - fullReader.scrollerBox.left) > 20)
    c.add('exit-fullscreen-relayout', e.sidebar?.panelMode === 'push' && er.length === 1 && er[0].title === EXPECT.left.title && ed.length === 1 && ep.length === 1 && shrunk, {
      group: 'lifecycle',
      expected: { panelMode: 'push', readers: 1, docks: 1, progress: 1, scrollerShrunk: true },
      actual: { panelMode: e.sidebar?.panelMode, readers: er.map(r => ({ title: r.title, scrollerBox: r.scrollerBox })), docks: ed.map(d => ({ title: d.title, box: d.box })), scrollerShrunk: shrunk, before: fullReader?.scrollerBox ?? null },
    })
    c.add('exit-fullscreen-reanchored', !!eDock.matched && bothDocksAnchored(e, [EXPECT.left.title]) && !!readerProgressAssoc(e, EXPECT.left.title).matched, {
      group: 'lifecycle', bug: true,
      expected: { dockAnchoredToNewScroller: true, progressAnchoredToNewScroller: true },
      actual: { scroller: eReader?.scrollerBox ?? null, dock: ed[0] ? { title: ed[0].title, box: ed[0].box, centerHit: ed[0].centerHit } : null, deltas: dockDeltas(eReader, ed[0]), progress: readerProgressAssoc(e, EXPECT.left.title).matches.map(p => p.box), assoc: summarizeAssoc(e, [EXPECT.left.title]) },
    })
    assessReaderDockAndProgress(c, e, EXPECT.left.title, 'after-exit-fullscreen', { bug: true })
    c.add('exit-fullscreen-html-clean', Object.keys(e.html?.v2Props || {}).length === 0, {
      group: 'lifecycle', bug: true,
      expected: { htmlV2Props: {} },
      actual: { htmlV2Props: e.html?.v2Props },
    })

    const sc = st('singleColumn') || {}
    const scReader = readerFor(sc, EXPECT.left.title)
    const scPanes = sc.panes || []
    c.add('single-column-layout', sc.sidebar?.panelMode === 'fullscreen' && scPanes.length === 1 && visReaders(sc).length === 1 && visDocks(sc).length === 1 && visProgress(sc).length === 1 && visPanels(sc).length === 0 && Object.keys(sc.html?.v2Props || {}).length === 0, {
      group: 'single-column',
      expected: { panelMode: 'fullscreen', panes: 1, readers: 1, docks: 1, progress: 1, panels: 0, htmlV2Props: {} },
      actual: { panelMode: sc.sidebar?.panelMode, panes: scPanes.map(p => p.box), readerTitles: visReaders(sc).map(r => r.title), dockTitles: visDocks(sc).map(d => d.title), progressCount: visProgress(sc).length, panels: visPanels(sc).length, htmlV2Props: sc.html?.v2Props },
    })
    assessReaderDockAndProgress(c, sc, EXPECT.left.title, 'single-column', { bug: true })
    c.add('single-column-dock-anchored', bothDocksAnchored(sc, [EXPECT.left.title]), {
      group: 'single-column', bug: true,
      expected: { dockAnchoredToScroller: true, progressAnchoredToScroller: true },
      actual: { scroller: scReader?.scrollerBox ?? null, docks: visDocks(sc).map(d => ({ title: d.title, box: d.box, centerHit: d.centerHit })), assoc: summarizeAssoc(sc, [EXPECT.left.title]) },
    })
    const expectedPersistedTheme = readerFor(fo, EXPECT.left.title)?.theme ?? null
    const expectedPersistedFont = readerFor(fo, EXPECT.left.title)?.style.fontSize ?? null
    c.add('single-column-persisted-settings', !!scReader && (!expectedPersistedTheme || scReader.theme === expectedPersistedTheme) && (!expectedPersistedFont || scReader.style.fontSize === expectedPersistedFont), {
      group: 'single-column',
      expected: { theme: expectedPersistedTheme, fontSize: expectedPersistedFont, note: 'reload reads shared localStorage settings (normal)' },
      actual: { readerTheme: scReader?.theme ?? null, readerFontSize: scReader?.style.fontSize ?? null },
    })

    const so = st('singleOutline') || {}
    const soReader = readerFor(so, EXPECT.left.title)
    const soOwn = findOwnedPanel(so, EXPECT.left.title, 'outline')
    const soPanel = soOwn.panel
    c.add('single-column-outline-panel', visPanelsOf(so, 'outline').length === 1 && !!soPanel && soPanel.focused === true && expandedIs(so, EXPECT.left.title, 'outline', true) && soPanel.theme === soReader?.theme && panelMatchesReader(soPanel, soReader).ok, {
      group: 'single-column',
      expected: { outlinePanels: 1, panelAnchoredInScroller: true, contentMatchesReader: true, themeMatches: true, focused: true },
      actual: { panels: visPanelsOf(so, 'outline').map(p => ({ box: p.box, theme: p.theme, focused: p.focused })), owned: soOwn.owned.length, expanded: dockActionExpanded(so, EXPECT.left.title, 'outline'), content: soPanel && soReader ? panelMatchesReader(soPanel, soReader) : null },
    })
    const scClosed = st('singleOutlineClosed') || {}
    c.add('single-column-panel-close', visPanels(scClosed).length === 0 && expandedIs(scClosed, EXPECT.left.title, 'outline', false) && bothDocksAnchored(scClosed, [EXPECT.left.title]), {
      group: 'single-column',
      expected: { panels: 0, collapsed: true, dockAnchored: true },
      actual: { panels: visPanels(scClosed).length, expanded: dockActionExpanded(scClosed, EXPECT.left.title, 'outline'), assoc: summarizeAssoc(scClosed, [EXPECT.left.title]) },
    })
  }

  return c
}

/* helpers used by assess (hoisted function declarations are fine) */
function focusedAnchoredOk(s, title) {
  if (!s) return false
  return !!readerProgressAssoc(s, title).matched
}
function bothDocksAnchored(s, titles) {
  if (!s) return false
  return titles.every(t => !!readerDockAssoc(s, t).matched)
}
function summarizeAssoc(s, titles) {
  if (!s) return null
  const out = {}
  for (const t of titles) {
    const a = readerDockAssoc(s, t)
    const p = readerProgressAssoc(s, t)
    out[t] = {
      reader: a.reader ? { scrollerBox: a.reader.scrollerBox, blocks: a.reader.blocks } : null,
      dock: a.titleDock ? { box: a.titleDock.box, deltas: dockDeltas(a.reader, a.titleDock), centerHit: a.titleDock.centerHit, topHit: a.reader?.topHit ?? null } : null,
      fitAnyCount: a.fitAny.length,
      progress: p.matches.map(x => x.box),
      matched: !!a.matched,
      progressMatched: !!p.matched,
    }
  }
  return out
}

/* ───────────────────────────── main ───────────────────────────── */

function buildInfo() {
  const root = join(BENCH_ROOT, '..')
  const info = { scriptVersion: SCRIPT_VERSION, packageVersion: null, libClientMtime: null, libClientBytes: null, srcReaderMtime: null }
  try { info.packageVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version } catch {}
  try { const st = statSync(join(root, 'lib', 'client.js')); info.libClientMtime = st.mtime.toISOString(); info.libClientBytes = st.size } catch {}
  try { info.srcReaderMtime = statSync(join(root, 'src', 'client', 'Reader.jsx')).mtime.toISOString() } catch {}
  return info
}

function buildPerReader(stages) {
  const dual = stages.dual || {}
  const out = {}
  const outline = stages.outlineBoth || {}
  const settings = stages.settingsBoth || {}
  const themeLeft = stages.themeLeft || {}
  for (const side of ['left', 'right']) {
    const title = EXPECT[side].title
    const r = readerFor(dual, title)
    const a = readerDockAssoc(dual, title)
    const p = readerProgressAssoc(dual, title)
    const op = findOwnedPanel(outline, title, 'outline').panel
    const sp = findOwnedPanel(settings, title, 'settings').panel
    const opts = {}
    for (const key of ['bg', 'panelBg', 'fg', 'accent']) opts[key] = r?.tokens?.[key] ?? null
    out[title] = {
      side,
      title,
      paneId: r?.paneId ?? null,
      scrollerBox: r?.scrollerBox ?? null,
      readerBox: r?.readerBox ?? null,
      dockBox: a.matched?.box ?? a.titleDock?.box ?? null,
      dockTitle: a.titleDock?.title ?? null,
      dockDeltas: dockDeltas(r, a.matched || a.titleDock),
      progressBox: p.matched?.box ?? p.matches[0]?.box ?? null,
      outlinePanelBox: op?.box ?? null,
      settingsPanelBox: sp?.box ?? null,
      theme: { initial: r?.theme ?? null, afterLeftTheme: readerFor(themeLeft, title)?.theme ?? null },
      tokens: opts,
      scrollAtDual: r?.scroll ?? null,
    }
  }
  return out
}

function formatSummary(report) {
  const checks = report.checks || []
  const failed = checks.filter(c => !c.ok && c.severity !== 'warn')
  const warns = checks.filter(c => !c.ok && c.severity === 'warn')
  const lines = []
  lines.push(`multipane verification — tag=${report.tag} expect=${report.expect} verdict=${report.verdict} exit=${report.exitCode}`)
  lines.push(`when=${report.startedAt} durationMs=${report.durationMs} script=${report.scriptVersion} pkg=${report.build?.packageVersion || '?'} lib=${report.build?.libClientMtime || '?'}`)
  lines.push(`checks: ${checks.length} total, ${checks.length - failed.length - warns.length} passed, ${failed.length} failed, ${warns.length} warning(s)`)
  lines.push('')
  lines.push('Per reader (dual-pane stage):')
  for (const [title, r] of Object.entries(report.perReader || {})) {
    lines.push(`  ${r.side.padEnd(5)} ${title}`)
    lines.push(`    scroller ${JSON.stringify(r.scrollerBox)}`)
    lines.push(`    dock     ${JSON.stringify(r.dockBox)} delta=${JSON.stringify(r.dockDeltas)}`)
    lines.push(`    progress ${JSON.stringify(r.progressBox)}`)
    lines.push(`    panels   outline=${JSON.stringify(r.outlinePanelBox)} settings=${JSON.stringify(r.settingsPanelBox)}`)
    lines.push(`    theme    ${JSON.stringify(r.theme)} tokens=${JSON.stringify(r.tokens)}`)
  }
  const themeStage = report.stages?.themeLeft
  if (themeStage) {
    lines.push('')
    lines.push('Theme isolation (left theme switched):')
    for (const side of ['left', 'right']) {
      const title = EXPECT[side].title
      const r = readerFor(themeStage, title)
      const a = readerDockAssoc(themeStage, title)
      const pa = findOwnedPanel(themeStage, title, 'settings').panel
      lines.push(`  ${side.padEnd(5)} ${title}: reader=${r?.theme} dock=${a.titleDock?.theme} progress=${readerProgressAssoc(themeStage, title).matched?.theme} settingsPanel=${pa?.theme} activeCard=${pa?.activeTheme} color=${r?.style.color} dockBg=${a.titleDock?.computed.backgroundColor}`)
    }
  }
  lines.push('')
  lines.push('Key measured rows:')
  for (const row of report.measurements || []) lines.push('  ' + row)
  if (failed.length) {
    lines.push('')
    lines.push('FAILED checks:')
    for (const f of failed) lines.push(`  - [${f.group}] ${f.id}${f.bug ? ' (bug-sensitive)' : ''}`)
  }
  if (warns.length) {
    lines.push('')
    lines.push('Warnings:')
    for (const w of warns) lines.push(`  - [${w.group}] ${w.id}`)
  }
  lines.push('')
  lines.push(`screenshots: ${report.screenshots.join(', ') || '(none)'}`)
  lines.push(`artifacts: ${report.outDir}`)
  if (report.pageErrors?.length) lines.push(`pageErrors: ${report.pageErrors.length} (see report.json)`)
  if (report.fatalError) lines.push(`fatalError: ${report.fatalError.message}`)
  return lines.join('\n')
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(HELP)
    if (opts.badOption) { console.error(`unknown/invalid option: ${opts.badOption}`); process.exitCode = 2 }
    return
  }
  const outDir = join(BENCH_ROOT, 'out', 'multipane-' + opts.tag)
  mkdirSync(outDir, { recursive: true })
  RUN_OUT = outDir
  const startedAt = new Date()
  const startMs = startedAt.getTime()
  const stages = {}
  const report = {
    scriptVersion: SCRIPT_VERSION,
    tag: opts.tag,
    expect: opts.expect,
    outDir,
    startedAt: startedAt.toISOString(),
    build: buildInfo(),
    environment: { dshUrl: process.env.MULTIPANE_DSH_URL || '(bench/out/env/dsh-url.txt)', reset: opts.reset, restore: opts.restore },
  }
  let fatalError = null
  let cleanup = { restored: false, skipped: !opts.restore }
  let originalStorage = null
  let pageErrorsDuringRun = []
  let pageErrorsAfterCleanup = []
  let cdp = null
  let pageErrors = []
  let checks = null

  const events = []
  const mark = label => events.push({ label, atMs: Date.now() - startMs })

  try {
    const conn = await connect({ navigate: true })
    cdp = conn.cdp
    pageErrors = conn.pageErrors
    await waitFor(cdp, pageAppReady, [], { timeoutMs: 20000, label: 'app-ready-initial' })
    await sleep(500)
    await dismissOverlays(cdp)
    originalStorage = await captureStorage(cdp)
    report.initialStorage = { settings: originalStorage.settings, sidebarKeys: Object.keys(originalStorage.sidebar) }
    mark('connected')

    if (opts.reset) {
      const cleared = await clearSidebarLayout(cdp)
      report.reset = { clearedSidebarKeys: cleared }
      await reloadAndWait(cdp)
      mark('reset-reloaded')
    } else {
      report.reset = { clearedSidebarKeys: [], skipped: true }
    }

    /* ── build two-pane scenario through the UI ── */
    const built = await buildTwoPane(cdp)
    report.buildSteps = built
    mark('two-pane-built')
    const dualStable = await waitSnapshotStable(cdp, twoPanePredicate, twoPaneKey, { timeoutMs: 30000, stableMs: 700, label: 'two-pane-stable' })
    stages.dual = dualStable.snapshot
    await shot(cdp, '01-two-readers.png')
    mark('dual-captured')

    /* ── progress: scroll right reader only ── */
    await evalPage(cdp, () => {
      const rs = [...document.querySelectorAll('[data-v2-reader]')].filter(r => r.getClientRects().length)
      const r = rs.find(x => (x.querySelector('.v2-title')?.innerText || '').trim() === 'long-annotated')
      const sc = r?.closest('[data-textpreview-body]')
      if (!sc) return false
      sc.scrollTop = Math.round((sc.scrollHeight - sc.clientHeight) * 0.5)
      return sc.scrollTop
    })
    await sleep(800)
    stages.scrolled = await snapshot(cdp)
    await evalPage(cdp, () => { for (const sc of document.querySelectorAll('[data-textpreview-body]')) sc.scrollTop = 0; return true })
    await sleep(700)
    stages.scrollReset = await snapshot(cdp)
    mark('progress-tested')

    /* ── outline panels: left, Escape; right, Escape; both, Escape once ── */
    await clickExpr(cdp, exprDockButton(EXPECT.left.title, 'outline'), 'left-outline-open')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="outline"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 4000, label: 'outline-left-open' })
    await sleep(380)
    stages.outlineLeft = await snapshot(cdp)
    await shot(cdp, '02-outline-left.png')

    await pressEscape(cdp)
    await sleep(150)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel]')].filter(p => p.getClientRects().length).length === 0, [], { timeoutMs: 3000, label: 'outline-left-escaped' })
    await sleep(350)
    stages.escapeLeftOutline = await snapshot(cdp)

    await clickExpr(cdp, exprDockButton(EXPECT.right.title, 'outline'), 'right-outline-open')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="outline"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 4000, label: 'outline-right-open' })
    await sleep(380)
    stages.outlineRightOnly = await snapshot(cdp)
    await shot(cdp, '03-outline-right.png')

    await pressEscape(cdp)
    await sleep(150)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel]')].filter(p => p.getClientRects().length).length === 0, [], { timeoutMs: 3000, label: 'outline-right-escaped' })
    await sleep(350)
    stages.escapeRightOutline = await snapshot(cdp)

    await clickExpr(cdp, exprDockButton(EXPECT.left.title, 'outline'), 'left-outline-open-again')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="outline"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 4000, label: 'outline-both-left' })
    await sleep(350)
    await clickExpr(cdp, exprDockButton(EXPECT.right.title, 'outline'), 'right-outline-open-again')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="outline"]')].filter(p => p.getClientRects().length).length >= 2, [], { timeoutMs: 4000, label: 'outline-both-open' })
    await sleep(400)
    stages.outlineBoth = await snapshot(cdp)
    await shot(cdp, '04-outline-both.png')

    await pressEscape(cdp)
    await sleep(180)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="outline"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 3000, label: 'outline-both-escape-one-left' })
    await sleep(400)
    stages.escapeBothOutlines = await snapshot(cdp)
    await shot(cdp, '05-outline-after-escape.png')

    await closeAllPanels(cdp, 'close-remaining-outline')
    stages.outlineAfterClose = await snapshot(cdp)
    mark('outlines-tested')

    /* ── settings panels: left, right, Escape once, close ── */
    await clickExpr(cdp, exprDockButton(EXPECT.left.title, 'settings'), 'left-settings-open')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="settings"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 4000, label: 'settings-left-open' })
    await sleep(380)
    stages.settingsLeft = await snapshot(cdp)
    await shot(cdp, '06-settings-left.png')

    await clickExpr(cdp, exprDockButton(EXPECT.right.title, 'settings'), 'right-settings-open')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="settings"]')].filter(p => p.getClientRects().length).length >= 2, [], { timeoutMs: 4000, label: 'settings-both-open' })
    await sleep(400)
    stages.settingsBoth = await snapshot(cdp)
    await shot(cdp, '07-settings-both.png')

    await pressEscape(cdp)
    await sleep(180)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="settings"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 3000, label: 'settings-escape-one-left' })
    await sleep(400)
    stages.escapeSettings = await snapshot(cdp)
    await shot(cdp, '08-settings-after-escape.png')

    await closeAllPanels(cdp, 'close-remaining-settings')
    stages.settingsAfterClose = await snapshot(cdp)
    mark('settings-tested')

    /* ── theme + font isolation (both settings panels open) ── */
    await clickExpr(cdp, exprDockButton(EXPECT.left.title, 'settings'), 'left-settings-open-theme')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="settings"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 4000, label: 'theme-settings-left' })
    await sleep(300)
    await clickExpr(cdp, exprDockButton(EXPECT.right.title, 'settings'), 'right-settings-open-theme')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="settings"]')].filter(p => p.getClientRects().length).length >= 2, [], { timeoutMs: 4000, label: 'theme-settings-both' })
    await sleep(400)
    stages.themeBase = await snapshot(cdp)
    const baseLeftTheme = readerFor(stages.themeBase, EXPECT.left.title)?.theme

    await clickExpr(cdp, exprDockButton(EXPECT.left.title, 'theme'), 'left-theme-toggle')
    await waitFor(cdp, (oldTheme) => {
      const rs = [...document.querySelectorAll('[data-v2-reader]')].filter(r => r.getClientRects().length)
      const r = rs.find(x => (x.querySelector('.v2-title')?.innerText || '').trim() === 'small-doc')
      return !!r && r.getAttribute('data-v2-theme') !== oldTheme
    }, [baseLeftTheme], { timeoutMs: 4000, label: 'theme-change-applied' })
    await sleep(450)
    stages.themeLeft = await snapshot(cdp)
    await shot(cdp, '09-theme-left-changed.png')

    const baseLeftFontPx = parseFloat(readerFor(stages.themeBase, EXPECT.left.title)?.style.fontSize || 'NaN')
    await clickExpr(cdp, exprDockFontStep(EXPECT.left.title, 'up'), 'left-font-up')
    await waitFor(cdp, (oldPx) => {
      const rs = [...document.querySelectorAll('[data-v2-reader]')].filter(r => r.getClientRects().length)
      const r = rs.find(x => (x.querySelector('.v2-title')?.innerText || '').trim() === 'small-doc')
      return !!r && parseFloat(getComputedStyle(r).fontSize) !== oldPx
    }, [baseLeftFontPx], { timeoutMs: 4000, label: 'font-change-applied' })
    await sleep(450)
    stages.fontLeft = await snapshot(cdp)
    await shot(cdp, '10-font-left-changed.png')

    await closeAllPanels(cdp, 'close-settings-after-theme')
    stages.settingsClosedAfterTheme = await snapshot(cdp)
    mark('theme-font-tested')

    /* ── Ctrl+F / "/" keyboard routing ── */
    await clickReaderTitle(cdp, EXPECT.left.title)
    await pressCtrlF(cdp)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="search"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 3500, label: 'search-left-open' })
    await sleep(420)
    stages.searchLeft = await snapshot(cdp)
    await shot(cdp, '11-search-left-ctrl-f.png')
    await pressEscape(cdp)
    await sleep(150)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel]')].filter(p => p.getClientRects().length).length === 0, [], { timeoutMs: 3000, label: 'search-left-escaped' })
    await sleep(380)
    stages.escapeSearchLeft = await snapshot(cdp)

    await clickReaderTitle(cdp, EXPECT.right.title)
    await pressCtrlF(cdp)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="search"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 3500, label: 'search-right-open' })
    await sleep(420)
    stages.searchRight = await snapshot(cdp)
    await shot(cdp, '12-search-right-ctrl-f.png')
    await pressEscape(cdp)
    await sleep(150)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel]')].filter(p => p.getClientRects().length).length === 0, [], { timeoutMs: 3000, label: 'search-right-escaped' })
    await sleep(380)
    stages.escapeSearchRight = await snapshot(cdp)

    await clickReaderTitle(cdp, EXPECT.right.title)
    await pressSlash(cdp)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="search"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 3500, label: 'slash-right-open' })
    await sleep(420)
    stages.slashRight = await snapshot(cdp)
    await pressEscape(cdp)
    await sleep(150)
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel]')].filter(p => p.getClientRects().length).length === 0, [], { timeoutMs: 3000, label: 'slash-right-escaped' })
    await sleep(380)
    stages.escapeSlashRight = await snapshot(cdp)
    mark('keyboard-tested')

    /* ── close the right reader tab, then exit fullscreen ── */
    await clickExpr(cdp, exprTabClose(1, EXPECT.right.file), 'close-right-tab')
    await sleep(500)
    const closedStable = await waitSnapshotStable(cdp, s => {
      const rs = visReaders(s)
      return rs.length === 1 && rs[0].title === EXPECT.left.title && visDocks(s).length === 1 && visProgress(s).length === 1 && visPanels(s).length === 0 && bothDocksAnchored(s, [EXPECT.left.title])
    }, s => JSON.stringify({ r: visReaders(s).map(x => [x.title, x.scrollerBox]), d: visDocks(s).map(x => [x.title, x.box]), p: visProgress(s).map(x => x.box) }), { timeoutMs: 8000, stableMs: 520, label: 'after-close-right-tab' })
    stages.afterCloseRightTab = closedStable.snapshot
    await shot(cdp, '13-after-close-right-tab.png')

    await clickExpr(cdp, exprVisibleLabel('退出全屏'), 'exit-fullscreen', { waitMs: 500 })
    await sleep(450)
    const exitStable = await waitSnapshotStable(cdp, s => {
      if (s.sidebar.panelMode !== 'push') return false
      const rs = visReaders(s)
      if (rs.length !== 1 || rs[0].title !== EXPECT.left.title) return false
      if (visDocks(s).length !== 1 || visProgress(s).length !== 1) return false
      return bothDocksAnchored(s, [EXPECT.left.title]) && !!readerProgressAssoc(s, EXPECT.left.title).matched
    }, s => JSON.stringify({ r: visReaders(s).map(x => [x.title, x.scrollerBox]), d: visDocks(s).map(x => [x.title, x.box]), p: visProgress(s).map(x => x.box) }), { timeoutMs: 8000, stableMs: 600, label: 'after-exit-fullscreen' })
    stages.afterExitFullscreen = exitStable.snapshot
    await shot(cdp, '14-after-exit-fullscreen.png')
    mark('close-and-exit-fullscreen-tested')

    /* ── single-column regression: clean reset, one reader ── */
    const cleared2 = await clearSidebarLayout(cdp)
    report.singleColumnReset = { clearedSidebarKeys: cleared2 }
    await reloadAndWait(cdp)
    await buildSingleColumn(cdp, EXPECT.left.file)
    const singleStable = await waitSnapshotStable(cdp, singlePanePredicate(EXPECT.left.title), singlePaneKey, { timeoutMs: 30000, stableMs: 700, label: 'single-column-stable' })
    stages.singleColumn = singleStable.snapshot
    await shot(cdp, '15-single-column.png')
    await clickExpr(cdp, exprDockButton(EXPECT.left.title, 'outline'), 'single-outline-open')
    await waitFor(cdp, () => [...document.querySelectorAll('[data-v2-panel][data-v2-panel="outline"]')].filter(p => p.getClientRects().length).length >= 1, [], { timeoutMs: 4000, label: 'single-outline-open' })
    await sleep(420)
    stages.singleOutline = await snapshot(cdp)
    await shot(cdp, '16-single-column-outline.png')
    await closeAllPanels(cdp, 'single-close-outline')
    stages.singleOutlineClosed = await snapshot(cdp)
    mark('single-column-tested')
  } catch (error) {
    fatalError = { message: error?.message || String(error), stack: String(error?.stack || '').slice(0, 2400), atMs: Date.now() - startMs }
  }

  pageErrorsDuringRun = (pageErrors || []).filter(e => {
    const t = Date.parse(e.at || '')
    return !Number.isFinite(t) || t >= startMs
  })

  /* ── restore original layout + settings (best effort) ── */
  if (opts.restore && cdp && !cdp.closed) {
    try {
      if (originalStorage) {
        await restoreStorage(cdp, originalStorage)
        cleanup = { restored: true, skipped: false, restoredSettings: originalStorage.settings != null, restoredSidebarKeys: Object.keys(originalStorage.sidebar).length }
      }
    } catch (error) {
      cleanup = { restored: false, skipped: false, error: error?.message || String(error) }
    }
  }
  pageErrorsAfterCleanup = (pageErrors || []).slice()

  try {
    if (fatalError) {
      const c = new Checks()
      c.add('run-completed', false, { group: 'harness', expected: { fatalError: null }, actual: fatalError })
      checks = c.list
    } else {
      checks = assess(stages).list
    }
  } catch (error) {
    fatalError = fatalError || { message: 'assessment: ' + (error?.message || String(error)), stack: String(error?.stack || '').slice(0, 2400) }
    checks = (checks || []).concat([{ id: 'assessment-completed', group: 'harness', severity: 'error', ok: false, expected: { fatalError: null }, actual: { message: error?.message || String(error) } }])
  }
  checks.push({
    id: 'no-fatal-page-errors',
    group: 'errors',
    severity: 'error',
    ok: pageErrorsDuringRun.filter(e => e.kind === 'exception' || e.kind === 'console.error' || e.kind === 'log.error').length === 0,
    bug: false,
    expected: { fatalPageErrors: 0 },
    actual: { total: pageErrorsDuringRun.length, entries: pageErrorsDuringRun.slice(0, 20) },
  })
  const fallbacks = run.log.filter(x => x.type === 'click' && x.mode === 'js-fallback')
  const failedClicks = run.log.filter(x => x.type === 'click' && x.ok === false)
  checks.push({
    id: 'interaction-real-clicks',
    group: 'interactions',
    severity: 'warn',
    ok: fallbacks.length === 0 && failedClicks.length === 0,
    expected: { jsFallbacks: 0, failedClicks: 0 },
    actual: { jsFallbacks: fallbacks.map(x => x.label), failedClicks: failedClicks.map(x => x.label) },
  })
  checks.push({
    id: 'interaction-fully-observed',
    group: 'interactions',
    severity: 'warn',
    ok: run.waits.every(w => w.ok),
    expected: { timedOutWaits: 0 },
    actual: { timedOutWaits: run.waits.filter(w => !w.ok).map(w => w.label) },
  })

  const failedErrors = checks.filter(c => !c.ok && c.severity !== 'warn')
  const failedWarnings = checks.filter(c => !c.ok && c.severity === 'warn')
  const bugSensitiveFailures = failedErrors.filter(x => x.bug)
  const bugReproduced = bugSensitiveFailures.some(x => x.id === 'docks-no-overlap' || x.id === 'dock-anchored-left' || x.id === 'dock-anchored-right')
  let exitCode
  let verdict
  if (opts.expect === 'bug') {
    verdict = bugReproduced ? 'BUG_REPRODUCED_AS_EXPECTED' : 'BUG_NOT_REPRODUCED'
    exitCode = bugReproduced ? 0 : 1
  } else {
    verdict = failedErrors.length === 0 && !fatalError ? 'PASS' : 'FAIL'
    exitCode = verdict === 'PASS' ? 0 : 1
  }

  const durationMs = Date.now() - startMs
  report.finishedAt = new Date().toISOString()
  report.durationMs = durationMs
  report.fatalError = fatalError
  report.verdict = verdict
  report.exitCode = exitCode
  report.bugReproduced = bugReproduced
  report.checks = checks
  report.summary = {
    checks: checks.length,
    passed: checks.filter(c => c.ok).length,
    failed: failedErrors.length,
    warnings: failedWarnings.length,
    failedIds: failedErrors.map(c => c.id),
    warningIds: failedWarnings.map(c => c.id),
  }
  report.perReader = buildPerReader(stages)
  report.stages = stages
  report.interactions = run.log
  report.waits = run.waits
  report.screenshots = run.screenshots
  report.pageErrors = pageErrorsDuringRun
  report.pageErrorsTotal = pageErrorsAfterCleanup.length
  report.cleanup = cleanup
  report.events = events
  report.measurements = [
    ...['left', 'right'].map(side => {
      const title = EXPECT[side].title
      const s = stages.dual || {}
      const r = readerFor(s, title)
      const a = readerDockAssoc(s, title)
      const p = readerProgressAssoc(s, title).matched
      return `${side} ${title}: scroller=${JSON.stringify(r?.scrollerBox)} dock=${JSON.stringify(a.titleDock?.box)} delta=${JSON.stringify(dockDeltas(r, a.titleDock))} progress=${JSON.stringify(p?.box)}`
    }),
    `html --v2-* inline: ${JSON.stringify(Object.keys(stages.dual?.html?.v2Props || {}))}`,
    `panel boxes outline: ${JSON.stringify(visPanelsOf(stages.outlineBoth, 'outline').map(p => p.box))}`,
    `panel boxes settings: ${JSON.stringify(visPanelsOf(stages.settingsBoth, 'settings').map(p => p.box))}`,
    `theme after left toggle: left=${readerFor(stages.themeLeft, EXPECT.left.title)?.theme} right=${readerFor(stages.themeLeft, EXPECT.right.title)?.theme}`,
    `fonts after left A+: left=${readerFor(stages.fontLeft, EXPECT.left.title)?.style.fontSize} right=${readerFor(stages.fontLeft, EXPECT.right.title)?.style.fontSize}`,
    `after close right tab: readers=${visReaders(stages.afterCloseRightTab).map(r => r.title)} dock=${JSON.stringify(visDocks(stages.afterCloseRightTab).map(d => d.box))}`,
    `after exit fullscreen: scroller=${JSON.stringify(readerFor(stages.afterExitFullscreen, EXPECT.left.title)?.scrollerBox)} dock=${JSON.stringify(visDocks(stages.afterExitFullscreen).map(d => d.box))}`,
    `single-column: scroller=${JSON.stringify(readerFor(stages.singleColumn, EXPECT.left.title)?.scrollerBox)} dock=${JSON.stringify(visDocks(stages.singleColumn).map(d => d.box))}`,
  ]
  report.targetUrl = (await (async () => { try { return (await cdp?.evaluate('location.origin + location.pathname')) || null } catch { return null } })())

  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 1))
  const summary = formatSummary(report)
  writeFileSync(join(outDir, 'summary.txt'), summary + '\n')
  console.log(summary)
  if (cdp && !cdp.closed) { try { cdp.close() } catch {} }
  process.exitCode = exitCode
}

/* ───────────────────────────── build helpers referencing UI ───────────────────────────── */

async function buildTwoPane(cdp) {
  const steps = []
  steps.push({ step: 'open-sidebar', ok: await ensureSidebarOpen(cdp) })
  steps.push({ step: 'fullscreen', ok: await ensureFullscreen(cdp) })
  steps.push({ step: 'split', ok: await ensureSplit(cdp) })
  steps.push({ step: 'open-left', ...(await ensureDocInPane(cdp, 0, EXPECT.left.file)) })
  steps.push({ step: 'open-right', ...(await ensureDocInPane(cdp, 1, EXPECT.right.file)) })
  return steps
}

async function buildSingleColumn(cdp, file) {
  const steps = []
  steps.push({ step: 'open-sidebar', ok: await ensureSidebarOpen(cdp) })
  steps.push({ step: 'fullscreen', ok: await ensureFullscreen(cdp) })
  steps.push({ step: 'open-doc', ...(await ensureDocInPane(cdp, 0, file)) })
  return steps
}

main().catch(error => {
  console.error('[multipane] fatal:', error?.stack || error)
  process.exitCode = 1
})
