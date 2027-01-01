/**
 * Better Markdown Reading v2 — virtualized reader.
 *
 * Architecture (see docs/SPEC.md):
 *  - Parse once per settled text (160 ms trailing debounce while streaming,
 *    max-wait so a continuous stream still refreshes), reusing the parser's
 *    cache for identical strings. Old blocks stay on screen while a streaming
 *    reparse is pending, so there is never a blank frame.
 *  - Every top-level block is a plain wrapper div with
 *    dangerouslySetInnerHTML; CSS content-visibility:auto virtualizes paint
 *    and layout. React only owns the document shell and floating chrome.
 *  - IntersectionObserver (600 px overscan) hydrates KaTeX / highlight.js only
 *    for blocks that approach the viewport. Wrappers are keyed by document +
 *    block id + HTML fingerprint so a changed block mounts a fresh node and
 *    stale hydration markers can never stick around.
 *  - Scroll progress is written straight to a portalled fill's transform from
 *    a single rAF; active outline heading changes at most once per observer
 *    batch. No React state updates per scroll frame.
 *  - Dock, outline/search/settings panels, toast and progress bar are portalled
 *    to document.body as position:fixed siblings of the host app.
 *  - Each mounted reader owns its pane geometry and theme tokens. The host can
 *    split the right sidebar into several panes (or float previews), so those
 *    values are scoped inline to this reader's own chrome instead of being
 *    written to shared <html> custom properties.
 */
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { parseDocument, findMatches } from './parser.js'
import { hydrateBlock, isBlockHydrated, normalizeCompatibilityTex, refreshMathFit } from './hydrate.js'
import {
  DEFAULT_SETTINGS, buildCssVars, getTheme, loadSettings, nextTheme, normalizeSettings, saveSettings,
} from './settings.js'
import { FloatingDock, OutlinePanel, SearchPanel, SettingsPanel, Toast, QuoteAction } from './ui.jsx'

const STREAM_DEBOUNCE_MS = 160
const STREAM_MAX_WAIT_MS = 420
const HYDRATE_ROOT_MARGIN = '600px 0px'
const HEADING_ROOT_MARGIN = '-8% 0px -82% 0px'
const FLASH_MS = 1200
const JUMP_OFFSET = 24
const JUMP_SETTLE_MS = 520
// Hydration (KaTeX / highlight.js) is the only heavy work left during a
// scroll. Intersecting blocks are queued and hydrated only after scrolling has
// genuinely paused (bursty wheel gestures pause ~0.3 s between flicks), in
// <=5 ms slices, so during a gesture the main thread only pays for
// content-visibility's own layout — never a 50 ms math/highlight batch.
const HYDRATE_IDLE_MS = 380
const HYDRATE_BUDGET_MS = 5

const EMPTY_BLOCKS = Object.freeze([])
const EMPTY_HEADINGS = Object.freeze([])
const EMPTY_MATCHES = Object.freeze([])
const EMPTY_OBJECT = Object.freeze({})
const ZERO_STATS = Object.freeze({ words: 0, cjk: 0, units: 0, minutes: 0 })
const ZERO_PANE_BOX = Object.freeze({ left: 0, top: 0, width: 0, right: 0 })
const JUMP_CANCEL_KEYS = new Set(['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' '])

/* Keyboard focus routing across simultaneously mounted readers (split panes or
   floating previews). Each Reader gets a stable instance id; the last one that
   received a pointer/focus interaction (or opened a panel) owns global reader
   shortcuts. Single-reader behaviour is unchanged because it is the only entry. */
let activeReaderInstance = null
/* id -> () => whether that instance's pane is currently visible on screen */
const mountedReaderInstances = new Map()

function markReaderInstanceActive(id) {
  if (id) activeReaderInstance = id
}

function isActiveReaderInstance(id) {
  if (activeReaderInstance && mountedReaderInstances.has(activeReaderInstance)) {
    const activeVisible = mountedReaderInstances.get(activeReaderInstance)
    if (typeof activeVisible === 'function' && activeVisible()) return activeReaderInstance === id
  }
  for (const [mountedId, isVisible] of mountedReaderInstances) {
    if (typeof isVisible === 'function' && isVisible()) return mountedId === id
  }
  return false
}

/* ───────────────────────────── i18n ───────────────────────────── */

const MESSAGES = {
  zh: {
    'dock.label': '阅读工具',
    'toolbar.label': '阅读器工具栏',
    'theme.label': '主题',
    'font.down': '减小字号',
    'font.up': '增大字号',
    'font.value': '字号 {size} px',
    'outline.open': '目录',
    'outline.title': '目录',
    'outline.aria': '文档目录',
    'outline.empty': '此文档没有标题',
    'search.open': '搜索文档',
    'search.label': '搜索',
    'search.openTitle': '搜索文档 (Ctrl/⌘ F)',
    'search.title': '搜索',
    'search.placeholder': '搜索文档内容…',
    'search.input': '搜索文档内容',
    'search.prev': '上一处匹配',
    'search.next': '下一处匹配',
    'search.clear': '清除搜索',
    'search.hint': '输入关键词搜索全文',
    'search.idle': '输入关键词，按 Enter 跳到下一处匹配',
    'search.none': '没有找到匹配内容',
    'search.results': '搜索结果',
    'search.more': '仅显示前 {shown} 条，共 {total} 条匹配',
    'settings.open': '阅读设置',
    'settings.label': '设置',
    'settings.title': '阅读设置',
    'settings.theme': '主题',
    'settings.fontSize': '字号',
    'settings.lineHeight': '行距',
    'settings.width': '版心宽度',
    'settings.font': '正文字体',
    'settings.reset': '恢复默认',
    'settings.resetDone': '已恢复默认设置',
    'settings.saveFailed': '无法保存设置（本地存储不可用）',
    'settings.shortcuts': 'Ctrl/⌘ F 搜索 · Esc 关闭',
    'close': '关闭',
    'theme.toggle': '切换主题 · 当前：{name}',
    'theme.switched': '主题已切换：{name}',
    'progress.label': '阅读进度',
    'reader.end': '完',
    'reader.untitled': '未命名文档',
    'reader.streaming': '生成中…',
    'reader.emptyTitle': '暂无内容',
    'reader.emptyHint': '这篇文档还是空的，暂时没有可阅读的内容。',
    'stats.units': '约 {units} 字',
    'stats.minutes': '约 {minutes} 分钟',
    'stats.headings': '{count} 个标题',
    'quote.action': '引用文本',
    'quote.tooltip': '引用到对话框',
    'quote.failed': '当前无法插入引用，请确认对话框可编辑',
  },
  en: {
    'dock.label': 'Reading tools',
    'toolbar.label': 'Reader toolbar',
    'theme.label': 'Theme',
    'font.down': 'Decrease font size',
    'font.up': 'Increase font size',
    'font.value': 'Font size {size} px',
    'outline.open': 'Outline',
    'outline.title': 'Outline',
    'outline.aria': 'Document outline',
    'outline.empty': 'No headings in this document',
    'search.open': 'Search document',
    'search.label': 'Search',
    'search.openTitle': 'Search document (Ctrl/⌘ F)',
    'search.title': 'Search',
    'search.placeholder': 'Search this document…',
    'search.input': 'Search document content',
    'search.prev': 'Previous match',
    'search.next': 'Next match',
    'search.clear': 'Clear search',
    'search.hint': 'Type to search',
    'search.idle': 'Type a keyword, then press Enter to jump to the next match',
    'search.none': 'No matches found',
    'search.results': 'Search results',
    'search.more': 'Showing first {shown} of {total} matches',
    'settings.open': 'Reading settings',
    'settings.label': 'Settings',
    'settings.title': 'Reading settings',
    'settings.theme': 'Theme',
    'settings.fontSize': 'Font size',
    'settings.lineHeight': 'Line height',
    'settings.width': 'Content width',
    'settings.font': 'Body font',
    'settings.reset': 'Reset to defaults',
    'settings.resetDone': 'Settings reset to defaults',
    'settings.saveFailed': 'Could not save settings (storage unavailable)',
    'settings.shortcuts': 'Ctrl/⌘ F search · Esc close',
    'close': 'Close',
    'theme.toggle': 'Switch theme · Current: {name}',
    'theme.switched': 'Theme: {name}',
    'progress.label': 'Reading progress',
    'reader.end': 'End',
    'reader.untitled': 'Untitled document',
    'reader.streaming': 'Streaming…',
    'reader.emptyTitle': 'No content',
    'reader.emptyHint': 'This document is empty. Nothing to read here yet.',
    'stats.units': '{units} words',
    'stats.minutes': '{minutes} min read',
    'stats.headings': '{count} headings',
    'quote.action': 'Quote text',
    'quote.tooltip': 'Quote in chat',
    'quote.failed': 'Could not insert the quote. Make sure the chat input is editable.',
  },
}

function detectLang() {
  try {
    if (typeof navigator === 'undefined' || !navigator) return 'en'
    const raw = navigator.language || (Array.isArray(navigator.languages) ? navigator.languages[0] : '') || ''
    return String(raw).toLowerCase().startsWith('zh') ? 'zh' : 'en'
  } catch (error) {
    return 'en'
  }
}

function makeT(lang) {
  const dictionary = MESSAGES[lang] || MESSAGES.en
  const fallback = MESSAGES.en
  function t(key, vars) {
    let template = dictionary[key]
    if (template === undefined) template = fallback[key]
    if (template === undefined) template = key
    if (vars && typeof vars === 'object') {
      for (const name of Object.keys(vars)) template = template.split('{' + name + '}').join(String(vars[name]))
    }
    return template
  }
  t.lang = lang
  return t
}

const LANG = detectLang()
const T = makeT(LANG)

/* ───────────────────────────── helpers ───────────────────────────── */

function nowMs() {
  try { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now() } catch (error) { return Date.now() }
}

function safeParse(source, images) {
  try {
    const parsed = typeof parseDocument === 'function' ? parseDocument(source, images) : null
    return {
      blocks: parsed && Array.isArray(parsed.blocks) ? parsed.blocks : EMPTY_BLOCKS,
      headings: parsed && Array.isArray(parsed.headings) ? parsed.headings : EMPTY_HEADINGS,
      stats: parsed && parsed.stats ? parsed.stats : ZERO_STATS,
    }
  } catch (error) {
    return { blocks: EMPTY_BLOCKS, headings: EMPTY_HEADINGS, stats: ZERO_STATS }
  }
}

function safeFindMatches(blocks, query) {
  try {
    const list = typeof findMatches === 'function' ? findMatches(blocks, query) : null
    return Array.isArray(list) ? list : EMPTY_MATCHES
  } catch (error) {
    return EMPTY_MATCHES
  }
}

/** Stable tiny fingerprint (FNV-1a) used only in React keys for changed blocks. */
function fingerprint(value) {
  const text = typeof value === 'string' ? value : ''
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function formatCount(value) {
  return String(Math.round(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function formatMinutes(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return '1'
  if (number >= 10) return String(Math.round(number))
  return String(Math.round(number * 10) / 10).replace(/\.0$/, '')
}

function titleFromAddress(address) {
  let raw = typeof address === 'string' ? address.trim() : ''
  if (!raw) return ''
  raw = raw.split(/[?#]/)[0]
  const parts = raw.split(/[\\/]+/).filter(Boolean)
  let base = parts.length ? parts[parts.length - 1] : raw
  try { base = decodeURIComponent(base) } catch (error) { /* keep raw */ }
  const stripped = base.replace(/\.(md|markdown|mdx|txt)$/i, '').trim()
  return stripped || base.trim()
}

function resolveTitle(address, headings) {
  const fromAddress = titleFromAddress(address)
  if (fromAddress) return fromAddress
  if (Array.isArray(headings)) {
    for (const heading of headings) {
      if (heading && typeof heading.text === 'string' && heading.text.trim()) return heading.text.trim().slice(0, 180)
    }
  }
  return T('reader.untitled')
}

function getScroller(root) {
  if (!root) return null
  return root.closest('[data-textpreview-body]') ?? root
}

/** True only while the host actually shows this pane on screen. */
function isPaneVisible(scroller, knownRect) {
  try {
    if (!scroller || typeof scroller.getBoundingClientRect !== 'function') return false
    const rect = knownRect || scroller.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) return false
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0
    if (!(rect.right > 0 && rect.bottom > 0 && rect.left < viewportWidth && rect.top < viewportHeight)) return false
    if (typeof scroller.closest === 'function' && scroller.closest('[inert], [aria-hidden="true"]')) return false
    const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(scroller) : null
    return !(style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'))
  } catch (error) {
    return false
  }
}

/** Host menus/modals own the keyboard while they are open (including Escape). */
function isHostOverlayOpen() {
  try {
    return typeof document !== 'undefined'
      && typeof document.querySelector === 'function'
      && Boolean(document.querySelector('[aria-modal="true"], [role="menu"], [data-menu-popup], [data-shortcut-modal], #root[inert]'))
  } catch (error) {
    return false
  }
}

/** Plain-text quote body from a rendered selection: keep line structure and indentation. */
function normalizeSelectionText(raw) {
  const text = String(raw == null ? '' : raw)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/^(?:[ \t]*\n)+/, '')
    .replace(/(?:\n[ \t]*)+$/, '')
  return /\S/.test(text) ? text : ''
}

const QUOTE_MATH_SELECTOR = '.v2-math-inline, .v2-math-block'

/**
 * Re-emit one inert formula placeholder as the TeX dialect the host chat
 * parser understands: `$…$` inline and `$$…$$` display (multiline display
 * delimiters sit on their own lines, matching DSH's own range-to-Markdown).
 */
function formatQuotedMath(tex, display) {
  const raw = normalizeCompatibilityTex(tex).trim()
  if (!raw) return ''
  if (display) {
    // Display formulas are visually blocks even when the source nests them in
    // a list item. Newlines keep them standalone after blockquote formatting;
    // normalizeSelectionText trims the padding when this is a top-level math block.
    const body = raw.includes('\n') ? '$$\n' + raw + '\n$$' : '$$' + raw + '$$'
    return '\n\n' + body + '\n\n'
  }
  return '$' + raw + '$'
}

/** Child-index path from `root` to `node`, used to mirror a Range into a clone. */
function nodePathFromRoot(root, node) {
  const path = []
  let current = node
  while (current && current !== root) {
    const parent = current.parentNode
    if (!parent) return null
    const index = Array.prototype.indexOf.call(parent.childNodes, current)
    if (index < 0) return null
    path.unshift(index)
    current = parent
  }
  return current === root ? path : null
}

function nodeAtPath(root, path) {
  let current = root
  for (let i = 0; i < path.length; i++) {
    const next = current.childNodes[path[i]]
    if (!next) return null
    current = next
  }
  return current
}

/**
 * A formula is atomic in the quote: if either range endpoint sits inside the
 * rendered KaTeX DOM, widen that edge to include the whole placeholder rather
 * than slicing glyphs out of its typeset layout.
 */
function widenMathBoundary(block, range, edge) {
  const node = edge === 'start' ? range.startContainer : range.endContainer
  const offset = edge === 'start' ? range.startOffset : range.endOffset
  // Cross-block selections use setStartBefore/setEndAfter, whose boundary lies
  // on the `.v2-blocks` container rather than inside this block. Treat such an
  // edge as the whole block so the clone range still starts/ends inside it.
  if (node !== block && !(node && block.contains(node))) {
    return { container: block, offset: edge === 'start' ? 0 : block.childNodes.length }
  }
  const element = node && node.nodeType === 1 ? node : node && node.parentElement
  const math = element && typeof element.closest === 'function' ? element.closest(QUOTE_MATH_SELECTOR) : null
  if (!math || !block.contains(math)) return { container: node, offset }
  const parent = math.parentNode
  const index = Array.prototype.indexOf.call(parent.childNodes, math)
  return { container: parent, offset: edge === 'start' ? index : index + 1 }
}

/**
 * Serialize one block's selected range with formulas restored to their original
 * `data-v2-tex` source. The block is cloned in memory and the Range is mirrored
 * onto the clone, so browser-native line breaks around lists/tables/cells stay
 * identical while cloned math placeholders are swapped for TeX text. Returns
 * null when mirroring fails (caller falls back to the plain DOM rendering).
 */
function rangeTextWithQuotedMath(range, block) {
  try {
    const start = widenMathBoundary(block, range, 'start')
    const end = widenMathBoundary(block, range, 'end')
    const startPath = nodePathFromRoot(block, start.container)
    const endPath = nodePathFromRoot(block, end.container)
    if (!startPath || !endPath) return null
    const clone = block.cloneNode(true)
    const cloneStart = nodeAtPath(clone, startPath)
    const cloneEnd = nodeAtPath(clone, endPath)
    if (!cloneStart || !cloneEnd) return null
    const cloneRange = document.createRange()
    cloneRange.setStart(cloneStart, start.offset)
    cloneRange.setEnd(cloneEnd, end.offset)
    const mathNodes = clone.querySelectorAll(QUOTE_MATH_SELECTOR)
    for (let i = 0; i < mathNodes.length; i++) {
      const math = mathNodes[i]
      const tex = math.getAttribute('data-v2-tex')
      if (typeof tex !== 'string' || !tex.trim()) continue
      const display = math.classList.contains('v2-math-block')
        || math.classList.contains('v2-math-display')
        || math.getAttribute('data-v2-display') === '1'
      math.textContent = formatQuotedMath(tex, display)
    }
    return cloneRange.toString()
  } catch (error) {
    return null
  }
}

function rectBox(rect) {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
}

/**
 * Browser Range#toString may glue selected top-level blocks together without a
 * separator on mouse drags. Read each touched block separately and re-join
 * them with a blank line, matching how Markdown paragraphs are quoted in chat.
 */
function extractSelectionText(range, blocksEl, startEl, endEl) {
  try {
    const startBlock = startEl.closest('.v2-block')
    const endBlock = endEl.closest('.v2-block')
    if (!startBlock || !endBlock) return ''
    const blocks = []
    for (const el of blocksEl.children) {
      if (el.nodeType === 1 && el.classList && el.classList.contains('v2-block')) blocks.push(el)
    }
    let startIndex = blocks.indexOf(startBlock)
    let endIndex = blocks.indexOf(endBlock)
    if (startIndex < 0 || endIndex < 0) return ''
    if (startIndex > endIndex) {
      const swap = startIndex
      startIndex = endIndex
      endIndex = swap
    }
    const parts = []
    for (let index = startIndex; index <= endIndex; index += 1) {
      const block = blocks[index]
      const partRange = document.createRange()
      if (index === startIndex) partRange.setStart(range.startContainer, range.startOffset)
      else partRange.setStartBefore(block)
      if (index === endIndex) partRange.setEnd(range.endContainer, range.endOffset)
      else partRange.setEndAfter(block)
      const hasMath = Boolean(block.querySelector(QUOTE_MATH_SELECTOR))
      const withMath = hasMath ? rangeTextWithQuotedMath(partRange, block) : null
      const cleaned = normalizeSelectionText(withMath === null ? partRange.toString() : withMath)
      if (cleaned) parts.push(cleaned)
    }
    return parts.join('\n\n')
  } catch (error) {
    return ''
  }
}

/**
 * Read the live DOM selection only when both ends live inside this reader's
 * article blocks. Returns the visible text plus endpoint geometry for the pill.
 */
function readReaderSelection(blocksEl) {
  try {
    if (!blocksEl || typeof window === 'undefined' || typeof document === 'undefined') return null
    if (typeof window.getSelection !== 'function') return null
    const sel = window.getSelection()
    if (!sel || sel.rangeCount !== 1 || sel.isCollapsed) return null
    const range = sel.getRangeAt(0)
    if (!range || range.collapsed) return null
    if (!blocksEl.contains(range.startContainer) || !blocksEl.contains(range.endContainer)) return null
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement
    const endEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement
    if (!startEl || !endEl) return null
    if (startEl.closest('button, .v2-copy, .v2-code-lang') || endEl.closest('button, .v2-copy, .v2-code-lang')) return null
    const text = normalizeSelectionText(extractSelectionText(range, blocksEl, startEl, endEl))
    if (!text) return null
    const rects = [...range.getClientRects()].filter(rect => rect.width > 1 && rect.height > 1)
    const fallback = range.getBoundingClientRect()
    const first = rects.length ? rects[0] : fallback
    const last = rects.length ? rects[rects.length - 1] : fallback
    if (!first || !last || !(first.width > 0) || !(last.width > 0)) return null
    let backward = sel.direction === 'backward'
    if (sel.direction !== 'forward' && sel.direction !== 'backward') {
      try {
        const anchor = document.createRange()
        anchor.setStart(sel.anchorNode, sel.anchorOffset)
        anchor.collapse(true)
        backward = anchor.compareBoundaryPoints(window.Range.START_TO_START, range) > 0
      } catch (error) {
        backward = false
      }
    }
    return {
      text,
      direction: backward ? 'backward' : 'forward',
      firstRect: rectBox(first),
      lastRect: rectBox(last),
    }
  } catch (error) {
    return null
  }
}

function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch (error) {
    return false
  }
}

function isTypingTarget(target) {
  if (!target || typeof target !== 'object') return false
  if (target.isContentEditable) return true
  if (typeof target.closest === 'function') {
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]'))
  }
  return false
}

/**
 * Cheap per-block height estimate for content-visibility `contain-intrinsic-size`.
 * Calibrated against the 437 KB fixture at default settings (17 px / 1.8 / 760 px
 * measure in the 616 px reader pane): estimated initial document height is within
 * ~0.3% of the fully laid-out height, so the scrollbar, outline jumps and the
 * progress ratio do not drift while content-visibility renders blocks on demand.
 */
function estimateBlockHeight(block, metrics) {
  const fs = metrics && metrics.fontSize > 0 ? metrics.fontSize : 17
  const lh = metrics && metrics.lineHeight > 0 ? metrics.lineHeight : 1.8
  const column = metrics && metrics.column > 0 ? metrics.column : 552
  const line = fs * lh
  const length = block && typeof block.text === 'string' ? block.text.length : 0
  const html = block && typeof block.html === 'string' ? block.html : ''
  const type = block && block.type
  if (type === 'anchor') return 0
  if (type === 'heading') {
    const level = Math.max(1, Math.min(6, Number(block.level) || 1))
    const spec = level === 1 ? [2.02, 1.2, 2.5, 1.05, 14]
      : level === 2 ? [1.56, 1.26, 2.65, 0.95, 14]
        : level === 3 ? [1.24, 1.36, 2.05, 0.62, 0]
          : level === 4 ? [1.04, 1.5, 1.7, 0.42, 0]
            : level === 5 ? [0.93, 1.5, 1.4, 0.34, 0]
              : [0.79, 1.55, 1.3, 0.3, 0]
    const [scale, headingLineHeight, marginTop, marginBottom, rule] = spec
    const headingCpl = Math.max(8, Math.floor(column / (fs * scale * 0.5)))
    const lines = Math.max(1, Math.ceil(length / headingCpl))
    return Math.round(16 * (marginTop + marginBottom) + lines * fs * scale * headingLineHeight + rule)
  }
  if (type === 'code') {
    const lines = (String(block.text || '').match(/\n/g) || []).length + 1
    return Math.round(fs * 1.6 + 62 + lines * fs * 0.835 * 1.68)
  }
  if (type === 'blockquote') {
    const quoteCpl = Math.max(12, Math.floor((column - 49) / (fs * 0.46)))
    return Math.round(fs * 1.5 + 30 + Math.max(1, Math.ceil(length / quoteCpl)) * fs * 1.005 * 1.72)
  }
  if (type === 'list') {
    const items = Math.max(1, (html.match(/<li[\s>]/g) || []).length)
    const listCpl = Math.max(12, Math.floor((column - fs * 1.7) / (fs * 0.46)))
    const lines = Math.max(items, Math.ceil(length / listCpl))
    return Math.round(fs + lines * line + items * fs * 0.72)
  }
  if (type === 'table') {
    const rows = Math.max(1, (html.match(/<tr[\s>]/g) || []).length)
    return Math.round(fs * 1.5 + 2 + 44 + Math.max(0, rows - 1) * 44.65 + 8)
  }
  if (type === 'math') return Math.round(fs + 16 + 96)
  if (type === 'hr') return 39
  const cpl = Math.max(16, Math.floor(column / (fs * 0.44)))
  if (type === 'paragraph') {
    return Math.round(fs + Math.max(1, Math.ceil(length / cpl)) * line + (html.includes('v2-math-inline') ? fs * 0.35 : 0))
  }
  return Math.round(fs + Math.max(1, Math.ceil(length / cpl)) * line)
}

/** Tiny read-only telemetry for benchmarks/devtools (window.__V2_BENCH__). */
function createTelemetry() {
  const telemetry = {
    version: 'v2',
    hydration: {
      queued: 0, hydrated: 0, slices: 0, sliceMs: [], maxSliceMs: 0, lastSliceMs: 0,
      firstQueuedAt: null, firstHydratedAt: null, lastHydratedAt: null, lastSliceAt: null,
      idleMs: HYDRATE_IDLE_MS, budgetMs: HYDRATE_BUDGET_MS,
    },
    progress: { writes: 0, lastAt: 0, ratio: 0 },
    scroll: { events: 0, lastAt: 0 },
  }
  telemetry.reset = function reset() {
    Object.assign(telemetry.hydration, {
      queued: 0, hydrated: 0, slices: 0, sliceMs: [], maxSliceMs: 0, lastSliceMs: 0,
      firstQueuedAt: null, firstHydratedAt: null, lastHydratedAt: null, lastSliceAt: null,
    })
    Object.assign(telemetry.progress, { writes: 0, lastAt: 0, ratio: 0 })
    Object.assign(telemetry.scroll, { events: 0, lastAt: 0 })
    return true
  }
  telemetry.snapshot = function snapshot() {
    return JSON.parse(JSON.stringify({ hydration: telemetry.hydration, progress: telemetry.progress, scroll: telemetry.scroll }))
  }
  return telemetry
}

/** Last heading at or before a block index (pure data lookup, no layout). */
function headingForBlock(headings, blockIndex) {
  if (!Array.isArray(headings) || headings.length === 0) return null
  let low = 0
  let high = headings.length - 1
  let found = null
  while (low <= high) {
    const middle = (low + high) >> 1
    const heading = headings[middle]
    if (!heading) break
    if ((Number(heading.blockIndex) || 0) <= blockIndex) {
      found = heading
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found
}

/* ───────────────────────────── blocks ───────────────────────────── */

/**
 * Pure presentational list. Memoized so outline-active changes, panel toggles,
 * settings drags and toasts never reconcile the whole document again.
 */
const BlockList = React.memo(function BlockList({ blocks, docKey, hostRef, metrics }) {
  return (
    <div className="v2-blocks" ref={hostRef}>
      {blocks.map((block, position) => {
        if (!block || typeof block !== 'object') return null
        const index = typeof block.index === 'number' ? block.index : position
        const html = typeof block.html === 'string' ? block.html : ''
        const type = typeof block.type === 'string' && block.type ? block.type : 'other'
        const id = block.id || ('v2-b-' + index)
        const estimate = estimateBlockHeight(block, metrics)
        return (
          <div
            key={docKey + ':' + id + ':' + fingerprint(html)}
            className="v2-block"
            data-v2-block-index={index}
            data-v2-type={type}
            data-v2-block-id={id}
            data-v2-lang={block.lang || undefined}
            style={{ containIntrinsicSize: 'auto ' + estimate + 'px' }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )
      })}
    </div>
  )
})

/* ───────────────────────────── reader ───────────────────────────── */

export function Reader(props) {
  const instanceId = useId()
  const content = props ? props.content : undefined
  const text = content && content.kind === 'text' && typeof content.text === 'string' ? content.text : ''
  const streaming = Boolean(content && content.kind === 'text' && !content.eof)
  const resourceAddress = props && typeof props.resourceAddress === 'string' ? props.resourceAddress : ''
  const docKey = resourceAddress
  const inputActions = props && props.inputActions ? props.inputActions : null
  const canQuote = Boolean(inputActions && typeof inputActions.insertQuote === 'function')
  const resourceSnapshot = props && typeof props.useResource === 'function'
    ? props.useResource(resourceAddress)
    : null
  const documentPath = resourceSnapshot && resourceSnapshot.value && typeof resourceSnapshot.value.absolutePath === 'string'
    ? resourceSnapshot.value.absolutePath
    : ''
  const imageBaseUri = typeof document !== 'undefined' && typeof document.baseURI === 'string' ? document.baseURI : ''
  const imageContext = useMemo(() => ({ baseUri: imageBaseUri, documentPath }), [imageBaseUri, documentPath])

  /* settings */
  const [settings, setSettings] = useState(loadSettings)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const theme = settings.theme
  const cssVars = useMemo(() => buildCssVars(settings), [settings])

  /* parsed document: lazy initial parse avoids an empty first paint */
  const [doc, setDoc] = useState(() => ({ key: docKey, text, ...safeParse(text, imageContext) }))
  const lastParsedRef = useRef({ key: docKey, text, imageBaseUri, documentPath })
  const lastCommitAtRef = useRef(nowMs())
  const ready = doc.key === docKey
  const blocks = ready ? doc.blocks : EMPTY_BLOCKS
  const headings = ready ? doc.headings : EMPTY_HEADINGS
  const stats = ready ? doc.stats : ZERO_STATS
  const hasBlocks = blocks.length > 0

  /* overlay state */
  const [panel, setPanel] = useState(null)
  const panelRef = useRef(panel)
  panelRef.current = panel
  const [activeId, setActiveId] = useState(null)
  const [query, setQuery] = useState('')
  const queryRef = useRef(query)
  queryRef.current = query
  const [searchIndex, setSearchIndex] = useState(0)
  const searchIndexRef = useRef(searchIndex)
  searchIndexRef.current = searchIndex
  const [focusSignal, setFocusSignal] = useState(0)
  const [toast, setToast] = useState(null)
  const [quoteAction, setQuoteAction] = useState(null)
  const quoteActionRef = useRef(null)
  quoteActionRef.current = quoteAction
  const toastSeqRef = useRef(0)
  const [paneBox, setPaneBox] = useState(ZERO_PANE_BOX)
  const paneWidth = paneBox.width
  const telemetryRef = useRef(null)
  if (!telemetryRef.current) telemetryRef.current = createTelemetry()
  const telemetry = telemetryRef.current

  /* refs — never trigger renders */
  const rootRef = useRef(null)
  const blocksRef = useRef(null)
  const progressRef = useRef(null)
  const progressFillRef = useRef(null)
  const scrollerRef = useRef(null)
  const progressRafRef = useRef(0)
  const jumpTimerRef = useRef(0)
  const jumpSeqRef = useRef(0)
  const flashTimerRef = useRef(0)
  const flashElRef = useRef(null)
  const cancelJumpRef = useRef(null)
  const scheduleProgressRef = useRef(null)
  const prevDocKeyRef = useRef(docKey)
  const pendingJumpRef = useRef(null)
  const matchesRef = useRef(EMPTY_MATCHES)
  const activeLockRef = useRef(0)
  const headingsForJumpRef = useRef(headings)
  headingsForJumpRef.current = headings
  const lastScrollAtRef = useRef(0)
  // Hydration is only deferred for *user* scroll gestures (wheel, touch,
  // scrollbar drag, navigation keys). Content-visibility layout shifts and
  // programmatic scrollTop changes still emit `scroll` events; those must not
  // keep pausing the hydration pump (or scroll anchoring during hydration
  // would starve it).
  const lastUserScrollAtRef = useRef(0)
  const hydrateQueueRef = useRef([])
  const hydrateIdleTimerRef = useRef(0)
  const hydratePumpTimerRef = useRef(0)
  const pumpHydrationRef = useRef(null)
  const scheduleHydrationFlushRef = useRef(null)
  const hydrateSortedRef = useRef(false)

  /* derived view values */
  const title = useMemo(() => resolveTitle(resourceAddress, headings), [resourceAddress, headings])
  const headingByBlock = useMemo(() => {
    const map = new Map()
    for (const heading of headings) {
      if (heading && typeof heading.blockIndex === 'number') map.set(heading.blockIndex, heading)
    }
    return map
  }, [headings])
  const headingByBlockRef = useRef(headingByBlock)
  headingByBlockRef.current = headingByBlock
  // Every portal root receives the exact values for THIS reader: the palette
  // and typography from its own settings plus the measured box of its pane.
  // Nothing is published on <html>, so two split/floating readers can never
  // overwrite each other's toolbar, panel or progress position.
  const paneVars = useMemo(() => {
    if (!(paneBox.width > 0)) return EMPTY_OBJECT
    return {
      '--v2-pane-left': paneBox.left + 'px',
      '--v2-pane-top': paneBox.top + 'px',
      '--v2-pane-width': paneBox.width + 'px',
      '--v2-pane-right': paneBox.right + 'px',
    }
  }, [paneBox])
  const scopeStyle = useMemo(() => ({ ...cssVars, ...paneVars }), [cssVars, paneVars])
  const matches = useMemo(
    () => (query.trim() && blocks.length > 0 ? safeFindMatches(blocks, query) : EMPTY_MATCHES),
    [blocks, query],
  )
  matchesRef.current = matches
  const estimateMetrics = useMemo(() => {
    const width = paneWidth > 0 ? paneWidth : 616
    const measure = Math.min(width, settings.contentWidth)
    const gutter = Math.min(56, Math.max(22, width * 0.052))
    return {
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      column: Math.max(220, measure - gutter * 2),
    }
  }, [paneWidth, settings.fontSize, settings.lineHeight, settings.contentWidth])

  /* ── toasts & settings ── */
  const showToast = useCallback(message => {
    if (!message) return
    const id = ++toastSeqRef.current
    setToast({ id, message })
  }, [])
  const dismissToast = useCallback(() => { setToast(null) }, [])

  const updateSettings = useCallback(patch => {
    if (!patch || typeof patch !== 'object') return
    const next = normalizeSettings({ ...settingsRef.current, ...patch })
    settingsRef.current = next
    setSettings(next)
    if (!saveSettings(next)) showToast(T('settings.saveFailed'))
  }, [showToast])

  const resetSettings = useCallback(() => {
    const next = normalizeSettings({ ...DEFAULT_SETTINGS })
    settingsRef.current = next
    setSettings(next)
    showToast(saveSettings(next) ? T('settings.resetDone') : T('settings.saveFailed'))
  }, [showToast])

  const cycleTheme = useCallback(() => {
    const current = settingsRef.current
    const themeId = nextTheme(current.theme)
    const next = normalizeSettings({ ...current, theme: themeId })
    settingsRef.current = next
    setSettings(next)
    const saved = saveSettings(next)
    const themeObj = getTheme(themeId)
    const name = T.lang === 'zh' ? themeObj.name : themeObj.nameEn
    showToast(saved ? T('theme.switched', { name }) : T('settings.saveFailed'))
  }, [showToast])

  const stepFont = useCallback(delta => {
    updateSettings({ fontSize: settingsRef.current.fontSize + delta })
  }, [updateSettings])

  /* ── jumps ── */
  const flashBlock = useCallback(el => {
    if (!el || !el.classList) return
    window.clearTimeout(flashTimerRef.current)
    const previous = flashElRef.current
    if (previous && previous !== el) previous.classList.remove('v2-flash')
    flashElRef.current = el
    el.classList.remove('v2-flash')
    void el.offsetWidth
    el.classList.add('v2-flash')
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = 0
      el.classList.remove('v2-flash')
      if (flashElRef.current === el) flashElRef.current = null
    }, FLASH_MS)
  }, [])

  const jumpToBlock = useCallback((el, options) => {
    const opts = options || {}
    const root = rootRef.current
    const scroller = getScroller(root)
    if (!scroller || !el || typeof scroller.scrollTo !== 'function') return
    const offset = typeof opts.offset === 'number' ? opts.offset : JUMP_OFFSET
    const smooth = opts.smooth !== false && !prefersReducedMotion()
    const behavior = smooth ? 'smooth' : 'auto'
    const token = ++jumpSeqRef.current
    // Hold the outline highlight on the jump target while the smooth scroll
    // animates through intermediate headings; released on settle or as soon
    // as the user takes over scrolling.
    if (opts.lockActive !== false) activeLockRef.current = token
    const releaseLock = () => { if (activeLockRef.current === token) activeLockRef.current = 0 }
    const targetTop = () => {
      const scrollerRect = scroller.getBoundingClientRect()
      const rect = el.getBoundingClientRect()
      return Math.max(0, scroller.scrollTop + (rect.top - scrollerRect.top) - offset)
    }
    const correct = () => {
      if (jumpSeqRef.current !== token) return
      const desired = targetTop()
      // content-visibility estimates can shift the landing by a few pixels;
      // nudge once after the smooth scroll settles, only if the user has not
      // taken over scrolling in the meantime.
      if (Math.abs(desired - scroller.scrollTop) > 6) scroller.scrollTo({ top: desired, behavior: 'auto' })
    }
    scroller.scrollTo({ top: targetTop(), behavior })
    if (opts.flash) flashBlock(el)
    window.clearTimeout(jumpTimerRef.current)
    jumpTimerRef.current = 0
    if (!smooth) {
      // Let the browser apply the instant jump / IO callbacks first, then
      // hand control back to the observer.
      jumpTimerRef.current = window.setTimeout(() => { jumpTimerRef.current = 0; releaseLock() }, 80)
      return
    }
    let settled = false
    let timerId = 0
    const finish = () => {
      if (settled) return
      settled = true
      if (timerId && jumpTimerRef.current === timerId) {
        window.clearTimeout(timerId)
        jumpTimerRef.current = 0
      }
      try { scroller.removeEventListener('scrollend', onScrollEnd) } catch (error) { /* ignore */ }
      correct()
      releaseLock()
    }
    function onScrollEnd() { finish() }
    try {
      if ('onscrollend' in window || 'onscrollend' in scroller) scroller.addEventListener('scrollend', onScrollEnd)
    } catch (error) { /* ignore */ }
    timerId = window.setTimeout(finish, JUMP_SETTLE_MS)
    jumpTimerRef.current = timerId
  }, [flashBlock])

  const goToMatch = useCallback((match, options) => {
    const opts = options || {}
    if (!match) return
    const host = blocksRef.current
    if (!host) return
    const el = host.querySelector('[data-v2-block-index="' + Number(match.blockIndex) + '"]')
    if (!el) return
    // Search lands on a block; the active outline section is the last heading
    // at or before that block (data lookup, no extra layout).
    const section = headingForBlock(headingsForJumpRef.current, Number(match.blockIndex) || 0)
    setActiveId(section ? section.id : null)
    jumpToBlock(el, { offset: JUMP_OFFSET, smooth: opts.smooth !== false, flash: true })
  }, [jumpToBlock])

  const stepSearch = useCallback(delta => {
    const list = matchesRef.current
    const total = list.length
    if (!total) return
    const current = Math.min(Math.max(searchIndexRef.current || 0, 0), total - 1)
    const next = (current + (delta >= 0 ? 1 : -1) + total) % total
    searchIndexRef.current = next
    setSearchIndex(next)
    goToMatch(list[next])
  }, [goToMatch])

  const handleSelectMatch = useCallback((match, index) => {
    const list = matchesRef.current
    let next = typeof index === 'number' && index >= 0 && index < list.length ? index : -1
    if (next < 0 && match) next = list.indexOf(match)
    if (next >= 0) {
      searchIndexRef.current = next
      setSearchIndex(next)
    }
    goToMatch(match || list[next])
  }, [goToMatch])

  const handleQuery = useCallback(value => {
    const next = typeof value === 'string' ? value : ''
    if (queryRef.current === next) {
      pendingJumpRef.current = null
      return
    }
    queryRef.current = next
    pendingJumpRef.current = next.trim() ? next : null
    searchIndexRef.current = 0
    setSearchIndex(0)
    setQuery(next)
  }, [])

  const handleOutlineSelect = useCallback(heading => {
    if (!heading) return
    setPanel(null)
    if (heading.id) setActiveId(heading.id)
    const host = blocksRef.current
    if (!host) return
    const el = host.querySelector('[data-v2-block-index="' + Number(heading.blockIndex) + '"]')
    if (el) jumpToBlock(el, { offset: JUMP_OFFSET, smooth: true, flash: true })
  }, [jumpToBlock])

  /* ── panel controls ── */
  const closePanel = useCallback(() => { setPanel(null) }, [])
  const toggleOutline = useCallback(() => {
    markReaderInstanceActive(instanceId)
    setPanel(previous => (previous === 'outline' ? null : 'outline'))
  }, [instanceId])
  const toggleSettings = useCallback(() => {
    markReaderInstanceActive(instanceId)
    setPanel(previous => (previous === 'settings' ? null : 'settings'))
  }, [instanceId])
  const openSearch = useCallback(() => {
    markReaderInstanceActive(instanceId)
    setPanel('search')
    setFocusSignal(count => count + 1)
  }, [instanceId])
  const toggleSearch = useCallback(() => {
    markReaderInstanceActive(instanceId)
    if (panelRef.current === 'search') {
      setPanel(null)
      return
    }
    setPanel('search')
    setFocusSignal(count => count + 1)
  }, [instanceId])
  const closePanelFromKeyboard = useCallback(() => {
    const current = panelRef.current
    if (!current) return
    setPanel(null)
    window.requestAnimationFrame(() => {
      const button = [...document.querySelectorAll('.v2-dock-btn[data-v2-action="' + current + '"]')]
        .find(el => {
          const owner = el.closest('[data-v2-instance]')
          return Boolean(owner && owner.getAttribute('data-v2-instance') === instanceId)
        })
      if (button && typeof button.focus === 'function') {
        try { button.focus({ preventScroll: true }) } catch (error) { /* ignore */ }
      }
    })
  }, [instanceId])
  const dismissQuoteAction = useCallback(() => {
    setQuoteAction(previous => (previous ? null : previous))
  }, [])
  const handleQuoteAction = useCallback(() => {
    const found = readReaderSelection(blocksRef.current)
    if (!found) {
      dismissQuoteAction()
      return
    }
    if (!inputActions || typeof inputActions.insertQuote !== 'function') {
      dismissQuoteAction()
      return
    }
    let inserted = false
    try {
      inserted = Boolean(inputActions.insertQuote(found.text))
    } catch (error) {
      inserted = false
    }
    if (!inserted) {
      showToast(T('quote.failed'))
      return
    }
    try {
      const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null
      if (selection && typeof selection.removeAllRanges === 'function') selection.removeAllRanges()
    } catch (error) { /* ignore */ }
    dismissQuoteAction()
  }, [dismissQuoteAction, inputActions, showToast])

  /* ── progress: rAF -> direct style write, never React state ── */
  const updateProgressNow = useCallback(() => {
    const fill = progressFillRef.current
    const bar = progressRef.current
    const root = rootRef.current
    const scroller = scrollerRef.current || getScroller(root)
    if (!fill || !scroller) return
    const max = scroller.scrollHeight - scroller.clientHeight
    const ratio = max > 0 ? Math.min(1, Math.max(0, scroller.scrollTop / max)) : 0
    fill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')'
    telemetry.progress.writes += 1
    telemetry.progress.lastAt = nowMs()
    telemetry.progress.ratio = Math.round(ratio * 10000) / 10000
    if (bar) {
      const percent = Math.round(ratio * 100)
      const previous = bar.getAttribute('aria-valuenow')
      if (previous !== String(percent)) bar.setAttribute('aria-valuenow', String(percent))
    }
  }, [telemetry])

  const scheduleProgress = useCallback(() => {
    if (progressRafRef.current) return
    progressRafRef.current = window.requestAnimationFrame(() => {
      progressRafRef.current = 0
      updateProgressNow()
    })
  }, [updateProgressNow])

  scheduleProgressRef.current = scheduleProgress

  /* ── hydration scheduler: queue on intersect, flush after scroll idle in small slices ── */
  const scheduleHydrationFlush = useCallback(delay => {
    window.clearTimeout(hydrateIdleTimerRef.current)
    hydrateIdleTimerRef.current = window.setTimeout(() => {
      hydrateIdleTimerRef.current = 0
      if (hydrateQueueRef.current.length > 0 && !hydratePumpTimerRef.current) {
        hydratePumpTimerRef.current = window.setTimeout(() => { pumpHydrationRef.current?.() }, 0)
      }
    }, Math.max(0, delay))
  }, [])
  scheduleHydrationFlushRef.current = scheduleHydrationFlush

  const pumpHydration = useCallback(() => {
    hydratePumpTimerRef.current = 0
    const queue = hydrateQueueRef.current
    if (queue.length === 0) return
    const stats = telemetry.hydration
    if (nowMs() - lastUserScrollAtRef.current < HYDRATE_IDLE_MS - 8) {
      // The user started scrolling again: pause and resume after the next idle window.
      scheduleHydrationFlushRef.current?.(HYDRATE_IDLE_MS)
      return
    }
    const started = nowMs()
    // Blocks queued earlier in the gesture may now be far above the viewport.
    // One layout pass re-orders the whole queue so whatever is on screen at the
    // moment the user stops hydrates in the very first slices.
    if (!hydrateSortedRef.current) {
      hydrateSortedRef.current = true
      const scroller = scrollerRef.current || getScroller(rootRef.current)
      if (scroller && queue.length > 1) {
        try {
          const view = scroller.getBoundingClientRect()
          for (const item of queue) {
            const el = item && item.el
            if (!el || !el.isConnected) { item.distance = Number.MAX_SAFE_INTEGER; continue }
            const rect = el.getBoundingClientRect()
            item.distance = Math.max(0, view.top - rect.bottom, rect.top - view.bottom)
          }
          queue.sort((a, b) => a.distance - b.distance)
        } catch (error) { /* keep previous order */ }
      }
    }
    let hydratedCount = 0
    let heavyDone = 0
    while (queue.length > 0) {
      if (nowMs() - started >= HYDRATE_BUDGET_MS) break
      // At most one math/code-bearing block per slice: a whole frame's style
      // and layout work for that block never stacks with a second batch.
      if (heavyDone >= 1) break
      const item = queue.shift()
      const el = item && item.el
      if (!el || !el.isConnected) continue
      if (isBlockHydrated(el)) continue
      try { hydrateBlock(el, item.block) } catch (error) { /* hydration must never break reading */ }
      if (item.heavy) heavyDone += 1
      if (isBlockHydrated(el)) {
        hydratedCount += 1
        stats.hydrated += 1
        const at = nowMs()
        if (stats.firstHydratedAt === null) stats.firstHydratedAt = at
        stats.lastHydratedAt = at
      }
    }
    if (hydratedCount > 0) {
      const ended = nowMs()
      const duration = Math.round((ended - started) * 100) / 100
      stats.slices += 1
      stats.lastSliceMs = duration
      stats.lastSliceAt = ended
      if (duration > stats.maxSliceMs) stats.maxSliceMs = duration
      stats.sliceMs.push(duration)
      if (stats.sliceMs.length > 200) stats.sliceMs.shift()
      const root = rootRef.current
      if (root) {
        try { root.setAttribute('data-v2-hydrated-count', String(stats.hydrated)) } catch (error) { /* ignore */ }
      }
    }
    if (typeof scheduleProgressRef.current === 'function') scheduleProgressRef.current()
    if (queue.length > 0) {
      hydratePumpTimerRef.current = window.setTimeout(() => { pumpHydrationRef.current?.() }, 0)
    }
  }, [telemetry])
  pumpHydrationRef.current = pumpHydration

  /* ───────────────────────────── effects ───────────────────────────── */

  /* 1. parse scheduling: settled text & new docs parse at once, streaming coalesces. */
  useLayoutEffect(() => {
    const previous = lastParsedRef.current
    const sameDoc = previous.key === docKey
    const sameImages = previous.imageBaseUri === imageBaseUri && previous.documentPath === documentPath
    if (sameDoc && previous.text === text && sameImages) return undefined
    const commit = () => {
      const parsed = safeParse(text, imageContext)
      lastParsedRef.current = { key: docKey, text, imageBaseUri, documentPath }
      lastCommitAtRef.current = nowMs()
      setDoc({ key: docKey, text, ...parsed })
    }
    if (!streaming || !sameDoc || previous.text === '' || previous.text === text || !sameImages) {
      commit()
      return undefined
    }
    const elapsed = nowMs() - lastCommitAtRef.current
    const delay = Math.max(0, Math.min(STREAM_DEBOUNCE_MS, STREAM_MAX_WAIT_MS - elapsed))
    const timer = window.setTimeout(commit, delay)
    return () => window.clearTimeout(timer)
  }, [text, streaming, docKey, imageBaseUri, documentPath, imageContext])

  /* 2. measure this reader's own pane box. Portalled chrome gets the
        coordinates inline from scopeStyle, so split/floating readers each
        anchor to their own pane; no shared documentElement variables.
        Size changes come from ResizeObserver/resize; position or visibility
        changes without a resize (host sidebar collapse/expand, pane moves)
        are caught by IntersectionObserver + ancestor attribute mutations. */
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root || typeof window === 'undefined') return undefined
    const scroller = getScroller(root)
    if (!scroller) return undefined
    let followRaf = 0
    let followUntil = 0
    let followStable = 0
    let lastVisible = true
    let lastSignature = ''
    const apply = () => {
      try {
        const rect = scroller.getBoundingClientRect()
        const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0
        const visible = isPaneVisible(scroller, rect)
        const left = visible ? Math.max(0, Math.round(rect.left)) : 0
        const rightEdge = visible ? Math.round(rect.right) : 0
        const next = visible
          ? {
              left,
              top: Math.max(0, Math.round(rect.top)),
              width: Math.max(0, rightEdge - left),
              right: Math.max(0, Math.round(viewportWidth - rightEdge)),
            }
          : ZERO_PANE_BOX
        const signature = [next.left, next.top, next.width, next.right, visible ? 1 : 0].join('|')
        const changed = signature !== lastSignature
        const wasVisible = lastVisible
        lastSignature = signature
        lastVisible = visible
        // Re-entering the screen makes this pane the active reader again; a
        // collapsed/hidden pane must not keep owning global reader shortcuts.
        if (visible && !wasVisible) activeReaderInstance = instanceId
        // A collapsed/hidden pane must not keep owning global reader shortcuts;
        // leave focus routing to a visible reader (or the host).
        if (!visible && activeReaderInstance === instanceId) activeReaderInstance = null
        setPaneBox(previous => (
          previous.left === next.left
          && previous.top === next.top
          && previous.width === next.width
          && previous.right === next.right
            ? previous
            : next
        ))
        return changed
      } catch (error) { /* ignore */ }
      return false
    }
    /* A host transition can move a pane without changing its size and without
       firing another intersection threshold, so briefly follow the measurement
       on rAF until the box has been stable for a few frames. It only runs after
       a real trigger (never during scrolling), then stops. */
    const followGeometry = () => {
      followUntil = nowMs() + 1500
      followStable = 0
      if (followRaf) return
      const step = () => {
        followRaf = 0
        const changed = apply()
        if (changed) followStable = 0
        else followStable += 1
        if (nowMs() < followUntil && followStable < 6) {
          try { followRaf = window.requestAnimationFrame(step) } catch (error) { followRaf = 0 }
        }
      }
      try {
        followRaf = window.requestAnimationFrame(step)
      } catch (error) {
        followRaf = 0
      }
    }
    const trigger = () => {
      const beforeVisible = lastVisible
      const beforeSignature = lastSignature
      apply()
      if (!beforeVisible || !lastVisible || lastSignature !== beforeSignature) followGeometry()
    }
    apply()
    let resizeObserver = null
    if (typeof ResizeObserver === 'function') {
      try {
        resizeObserver = new ResizeObserver(trigger)
        resizeObserver.observe(scroller)
      } catch (error) { resizeObserver = null }
    }
    let intersectionObserver = null
    if (typeof IntersectionObserver === 'function') {
      try {
        intersectionObserver = new IntersectionObserver(trigger, { root: null, threshold: 0 })
        intersectionObserver.observe(scroller)
      } catch (error) { intersectionObserver = null }
    }
    let mutationObserver = null
    if (typeof MutationObserver === 'function') {
      try {
        mutationObserver = new MutationObserver(trigger)
        let node = scroller
        while (node && node.nodeType === 1) {
          mutationObserver.observe(node, {
            attributes: true,
            attributeFilter: ['style', 'class', 'hidden', 'inert', 'aria-hidden', 'data-sidebar-right-open', 'data-sidebar-right-panel', 'data-dockkit-pane-active', 'data-dockkit-float-active', 'data-rightbar-fullscreen'],
          })
          if (node === document.documentElement) break
          node = node.parentElement
        }
      } catch (error) { mutationObserver = null }
    }
    window.addEventListener('resize', trigger, { passive: true })
    return () => {
      window.removeEventListener('resize', trigger)
      if (resizeObserver) resizeObserver.disconnect()
      if (intersectionObserver) intersectionObserver.disconnect()
      if (mutationObserver) mutationObserver.disconnect()
      if (followRaf) {
        try { window.cancelAnimationFrame(followRaf) } catch (error) { /* ignore */ }
        followRaf = 0
      }
    }
  }, [docKey, instanceId])

  /* 2b-3. inline math scrollbars are opt-in: after a pane/font/width change,
        re-check whether any rendered formula truly exceeds its line width. */
  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    let raf = 0
    try {
      raf = window.requestAnimationFrame(() => {
        raf = 0
        try { refreshMathFit(root) } catch (_) {}
      })
    } catch (_) { raf = 0 }
    return () => { if (raf) window.cancelAnimationFrame(raf) }
  }, [paneWidth, settings.fontSize, settings.contentWidth, settings.font, blocks])

  /* 2b-2. mark the host scroller so CSS can theme the full reading pane
        without document-wide :has() selectors. */
  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const scroller = getScroller(root)
    if (!scroller) return undefined
    scroller.setAttribute('data-v2-scroller', '')
    scroller.setAttribute('data-v2-theme', theme)
    return () => {
      scroller.removeAttribute('data-v2-scroller')
      scroller.removeAttribute('data-v2-theme')
    }
  }, [theme, docKey])

  /* 2c. expose lightweight read-only telemetry for benchmarks/devtools. */
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    window.__V2_BENCH__ = telemetry
    return () => {
      if (window.__V2_BENCH__ === telemetry) {
        try { delete window.__V2_BENCH__ } catch (error) { window.__V2_BENCH__ = undefined }
      }
    }
  }, [telemetry])

  /* 3. document switch: clear transient overlay state, never touch host scroll. */
  useEffect(() => {
    if (prevDocKeyRef.current === docKey) return
    prevDocKeyRef.current = docKey
    pendingJumpRef.current = null
    queryRef.current = ''
    searchIndexRef.current = 0
    setQuery('')
    setSearchIndex(0)
    setActiveId(null)
    setPanel(null)
    setQuoteAction(null)
    window.clearTimeout(flashTimerRef.current)
    flashTimerRef.current = 0
    const previousFlash = flashElRef.current
    if (previousFlash) previousFlash.classList.remove('v2-flash')
    flashElRef.current = null
    window.clearTimeout(jumpTimerRef.current)
    jumpTimerRef.current = 0
    jumpSeqRef.current += 1
    activeLockRef.current = 0
    lastScrollAtRef.current = 0
    lastUserScrollAtRef.current = 0
    telemetry.reset()
  }, [docKey])

  /* 4. scroller: passive scroll -> one rAF progress write; wheel/touch cancels pending jump correction. */
  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const scroller = getScroller(root)
    if (!scroller) return undefined
    scrollerRef.current = scroller
    const onScroll = () => {
      lastScrollAtRef.current = nowMs()
      telemetry.scroll.events += 1
      telemetry.scroll.lastAt = lastScrollAtRef.current
      scheduleProgress()
    }
    const onResize = () => scheduleProgress()
    const onUserPointer = () => { lastUserScrollAtRef.current = nowMs() }
    const cancelJump = () => {
      if (jumpTimerRef.current) {
        window.clearTimeout(jumpTimerRef.current)
        jumpTimerRef.current = 0
      }
      lastScrollAtRef.current = nowMs()
      lastUserScrollAtRef.current = lastScrollAtRef.current
      jumpSeqRef.current += 1
      activeLockRef.current = 0
    }
    cancelJumpRef.current = cancelJump
    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('wheel', cancelJump, { passive: true })
    scroller.addEventListener('touchstart', cancelJump, { passive: true })
    scroller.addEventListener('pointerdown', onUserPointer, { passive: true })
    window.addEventListener('resize', onResize, { passive: true })
    scheduleProgress()
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('wheel', cancelJump)
      scroller.removeEventListener('touchstart', cancelJump)
      scroller.removeEventListener('pointerdown', onUserPointer)
      window.removeEventListener('resize', onResize)
      if (cancelJumpRef.current === cancelJump) cancelJumpRef.current = null
      if (scrollerRef.current === scroller) scrollerRef.current = null
    }
  }, [docKey, scheduleProgress])

  /* 5. progress recompute after each committed parse / content growth. */
  useEffect(() => {
    scheduleProgress()
  }, [blocks, docKey, scheduleProgress])

  useEffect(() => {
    const host = blocksRef.current
    if (!host || typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(() => { scheduleProgressRef.current?.() })
    observer.observe(host)
    return () => observer.disconnect()
  }, [hasBlocks, docKey])

  /* 6. lazy hydration: blocks within 600px of the viewport are queued; the
        scheduler above hydrates them once scrolling pauses (or immediately on
        a static open), in short slices. */
  useEffect(() => {
    const root = rootRef.current
    const host = blocksRef.current
    if (!root || !host || blocks.length === 0 || typeof IntersectionObserver !== 'function') return undefined
    const scroller = getScroller(root)
    if (!scroller) return undefined
    let observer
    try {
      observer = new IntersectionObserver(entries => {
        const now = nowMs()
        const queue = hydrateQueueRef.current
        let added = false
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const el = entry.target
          if (!el || !el.isConnected) { observer.unobserve(el); continue }
          if (isBlockHydrated(el)) { observer.unobserve(el); continue }
          const index = Number(el.getAttribute('data-v2-block-index'))
          let block = blocks[index]
          if (!block || (typeof block.index === 'number' && block.index !== index)) {
            block = blocks.find(item => item && item.index === index)
          }
          if (!block) { observer.unobserve(el); continue }
          observer.unobserve(el)
          // Screen-first ordering: blocks already inside the viewport (gap 0)
          // hydrate before the 600px overscan buffer.
          let distance = 0
          const rect = entry.boundingClientRect
          const rootRect = entry.rootBounds
          if (rect && rootRect) distance = Math.max(0, rootRect.top - rect.bottom, rect.top - rootRect.bottom)
          const html = typeof block.html === 'string' ? block.html : ''
          const heavy = block.type === 'code' || block.type === 'math' || html.indexOf('v2-math-') !== -1 || html.indexOf('v2-code') !== -1
          queue.push({ el, block, distance, heavy })
          telemetry.hydration.queued += 1
          hydrateSortedRef.current = false
          added = true
        }
        if (!added) return
        if (telemetry.hydration.firstQueuedAt === null) telemetry.hydration.firstQueuedAt = now
        queue.sort((a, b) => a.distance - b.distance)
        if (now - lastUserScrollAtRef.current < HYDRATE_IDLE_MS) {
          scheduleHydrationFlushRef.current?.(HYDRATE_IDLE_MS - (now - lastUserScrollAtRef.current))
        } else if (!hydratePumpTimerRef.current) {
          hydratePumpTimerRef.current = window.setTimeout(() => { pumpHydrationRef.current?.() }, 0)
        }
      }, { root: scroller, rootMargin: HYDRATE_ROOT_MARGIN, threshold: 0 })
    } catch (error) {
      observer = null
    }
    if (!observer) return undefined
    for (const el of host.querySelectorAll('.v2-block')) {
      if (!isBlockHydrated(el)) observer.observe(el)
    }
    const currentObserver = observer
    return () => {
      currentObserver.disconnect()
      hydrateQueueRef.current = []
      hydrateSortedRef.current = false
      window.clearTimeout(hydrateIdleTimerRef.current)
      hydrateIdleTimerRef.current = 0
      window.clearTimeout(hydratePumpTimerRef.current)
      hydratePumpTimerRef.current = 0
    }
  }, [blocks, docKey, telemetry])

  /* 7. active outline heading: only the heading inside the top 8–18% band counts. */
  useEffect(() => {
    const root = rootRef.current
    const host = blocksRef.current
    if (!root || !host || headings.length === 0 || typeof IntersectionObserver !== 'function') return undefined
    const scroller = getScroller(root)
    if (!scroller) return undefined
    const map = headingByBlockRef.current
    // Headings whose boxes currently overlap the 8–18% reading band. The
    // observer only reports state *changes*, so remember the live set across
    // callbacks and pick the topmost live heading (normally 1–3 rect reads per
    // callback, and none on scroll frames without a heading transition).
    const live = new Map()
    let observer
    try {
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const target = entry.target
          if (!target) continue
          const index = Number(target.getAttribute('data-v2-block-index'))
          const heading = map.get(index)
          if (!heading || !heading.id) continue
          if (entry.isIntersecting) live.set(heading.id, target)
          else live.delete(heading.id)
        }
        // While a jump animation is running, the target heading chosen at
        // click time stays active; the live set still tracks the scroll.
        if (activeLockRef.current) return
        if (live.size === 0) return
        let best = null
        for (const [id, el] of live) {
          if (!el || !el.isConnected) { live.delete(id); continue }
          let top
          try { top = el.getBoundingClientRect().top } catch (error) { continue }
          if (!best || top < best.top) best = { id, top }
        }
        if (best) setActiveId(previous => (previous === best.id ? previous : best.id))
      }, { root: scroller, rootMargin: HEADING_ROOT_MARGIN, threshold: 0 })
    } catch (error) {
      observer = null
    }
    if (!observer) return undefined
    for (const el of host.querySelectorAll('.v2-block[data-v2-type="heading"]')) observer.observe(el)
    return () => observer.disconnect()
  }, [blocks, headings, docKey])

  /* 8. while typing in search, jump to the first match of the new query. */
  useEffect(() => {
    const pending = pendingJumpRef.current
    if (pending === null || pending !== query) return
    pendingJumpRef.current = null
    const list = matchesRef.current
    if (!list.length) return
    searchIndexRef.current = 0
    setSearchIndex(0)
    goToMatch(list[0])
  }, [query, matches, goToMatch])

  /* 9. keep the match cursor inside the result list when the document shrinks/reparses. */
  useEffect(() => {
    if (searchIndex !== 0 && searchIndex >= matches.length) {
      searchIndexRef.current = 0
      setSearchIndex(0)
    }
  }, [matches, searchIndex])

  /* 10. close the floating panels if the document becomes empty. */
  useEffect(() => {
    if (!hasBlocks && panelRef.current !== null) setPanel(null)
  }, [hasBlocks])

  /* 10b. track which reader is active: clicks or focus anywhere in this pane's
         reader/chrome make it the owner of global reader shortcuts. */
  useLayoutEffect(() => {
    mountedReaderInstances.set(instanceId, () => {
      const currentRoot = rootRef.current
      if (!currentRoot || !currentRoot.isConnected) return false
      const scroller = getScroller(currentRoot)
      return Boolean(scroller && isPaneVisible(scroller))
    })
    if (!activeReaderInstance) activeReaderInstance = instanceId
    const belongs = target => {
      if (!target || typeof target !== 'object' || target.nodeType !== 1) return false
      const root = rootRef.current
      if (!root) return false
      if (typeof root.contains === 'function' && root.contains(target)) return true
      const scroller = getScroller(root)
      if (scroller && typeof scroller.contains === 'function' && scroller.contains(target)) return true
      const owner = typeof target.closest === 'function' ? target.closest('[data-v2-instance]') : null
      return Boolean(owner && owner.getAttribute('data-v2-instance') === instanceId)
    }
    const activate = event => {
      if (belongs(event.target)) markReaderInstanceActive(instanceId)
    }
    document.addEventListener('pointerdown', activate, true)
    document.addEventListener('focusin', activate, true)
    return () => {
      document.removeEventListener('pointerdown', activate, true)
      document.removeEventListener('focusin', activate, true)
      mountedReaderInstances.delete(instanceId)
      if (activeReaderInstance === instanceId) activeReaderInstance = null
    }
  }, [instanceId])

  /* 10c. reader text selection -> native-style quote action. The live
         selection is re-read on click, so a streaming reparse or focus change
         can never quote stale text. */
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined
    if (!canQuote || !hasBlocks) {
      setQuoteAction(previous => (previous ? null : previous))
      return undefined
    }
    const root = rootRef.current
    if (!root || !blocksRef.current) return undefined
    const scroller = getScroller(root)
    const clear = () => setQuoteAction(previous => (previous ? null : previous))
    let raf = 0
    let pointerSelecting = false
    const refresh = () => {
      const currentScroller = getScroller(rootRef.current) || scroller
      if (!currentScroller || !isPaneVisible(currentScroller)) { clear(); return }
      const found = readReaderSelection(blocksRef.current)
      if (!found) { clear(); return }
      const paneRect = currentScroller.getBoundingClientRect()
      const key = [
        found.direction,
        Math.round(found.firstRect.left), Math.round(found.firstRect.top),
        Math.round(found.lastRect.left), Math.round(found.lastRect.top),
        Math.round(paneRect.left), Math.round(paneRect.top),
        Math.round(paneRect.width), Math.round(paneRect.height),
      ].join('|')
      setQuoteAction(previous => {
        if (previous && previous.key === key) return previous
        return {
          key,
          anchor: {
            direction: found.direction,
            firstRect: found.firstRect,
            lastRect: found.lastRect,
            pane: { left: paneRect.left, top: paneRect.top, right: paneRect.right, bottom: paneRect.bottom },
          },
        }
      })
    }
    const schedule = () => {
      if (raf) return
      try {
        raf = window.requestAnimationFrame(() => { raf = 0; refresh() })
      } catch (error) {
        raf = 0
        refresh()
      }
    }
    const onPointerDown = event => {
      const target = event.target
      if (target && typeof target.closest === 'function' && target.closest('.v2-quote-action')) return
      const inBlocks = Boolean(target && blocksRef.current && blocksRef.current.contains(target))
      pointerSelecting = Boolean(inBlocks && (event.button === 0 || event.button === undefined))
      if (!inBlocks) clear()
    }
    const onPointerUp = () => {
      if (!pointerSelecting) return
      pointerSelecting = false
      schedule()
    }
    const onPointerCancel = () => { pointerSelecting = false }
    const onSelectionChange = () => { if (!pointerSelecting) schedule() }
    const onKeyUp = event => {
      if (event.key === 'Escape') { clear(); return }
      schedule()
    }
    const onScroll = () => { clear() }
    const onResize = () => { clear() }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('pointercancel', onPointerCancel, true)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('resize', onResize, { passive: true })
    if (scroller) scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('pointercancel', onPointerCancel, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('resize', onResize)
      if (scroller) scroller.removeEventListener('scroll', onScroll)
      if (raf) {
        try { window.cancelAnimationFrame(raf) } catch (error) { /* ignore */ }
        raf = 0
      }
    }
  }, [canQuote, hasBlocks, docKey])

  /* 10d. never keep a stale quote pill once the pane is hidden or the doc empties. */
  useEffect(() => {
    if (!hasBlocks || !(paneBox.width > 0)) setQuoteAction(previous => (previous ? null : previous))
  }, [hasBlocks, paneBox.width])

  /* 10e. hash-only links scroll inside this reader instead of opening a new
         tab. The parser hides pure empty <a> anchors as jump targets and marks
         these links; a bare '#' returns to the top of the document. */
  useEffect(() => {
    const host = blocksRef.current
    if (!host || !hasBlocks) return undefined
    const onClick = event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const target = event.target
      if (!target || typeof target.closest !== 'function') return
      const link = target.closest('a[data-v2-anchor-link]')
      if (!link || !host.contains(link)) return
      event.preventDefault()
      markReaderInstanceActive(instanceId)
      const anchorId = link.getAttribute('data-v2-anchor-link') || ''
      if (!anchorId) {
        const scroller = getScroller(rootRef.current)
        if (scroller && typeof scroller.scrollTo === 'function') {
          scroller.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
        }
        return
      }
      let anchor = null
      const candidates = host.querySelectorAll('[id]')
      for (let k = 0; k < candidates.length; k += 1) {
        if (candidates[k].getAttribute('id') === anchorId) {
          anchor = candidates[k]
          break
        }
      }
      if (!anchor) return
      const block = anchor.closest('.v2-block') || anchor
      const following = block.getAttribute('data-v2-type') === 'anchor' && block.nextElementSibling
        && block.nextElementSibling.classList
        && block.nextElementSibling.classList.contains('v2-block')
        ? block.nextElementSibling
        : null
      jumpToBlock(block, { offset: JUMP_OFFSET, smooth: true, flash: !following })
      if (following) flashBlock(following)
    }
    host.addEventListener('click', onClick)
    return () => host.removeEventListener('click', onClick)
  }, [docKey, hasBlocks, instanceId, jumpToBlock, flashBlock])

  /* 11. keyboard: Ctrl/Cmd+F or / opens search, Escape closes the open panel.
         Only the reader that owns the event target (or is the active pane)
         responds, so split panes never close/open each other's panels. */
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onKeyDown = event => {
      if (event.defaultPrevented || event.isComposing) return
      const key = event.key
      const root = rootRef.current
      if (!root || !root.isConnected) return
      // A host modal/menu owns the keyboard while open; never steal Escape,
      // Ctrl/Cmd+F or "/" from settings, plugin dialogs or host menus.
      if (isHostOverlayOpen()) return
      const scroller = getScroller(root)
      if (!scroller || !isPaneVisible(scroller)) {
        if (activeReaderInstance === instanceId) activeReaderInstance = null
        return
      }
      const target = event.target
      const node = target && typeof target === 'object' && target.nodeType === 1 ? target : null
      const owner = node && typeof node.closest === 'function' ? node.closest('[data-v2-instance]') : null
      // A different reader instance owns the target (its pane root, dock or panel).
      if (owner && owner !== root && owner.getAttribute('data-v2-instance') !== instanceId) return
      const ownsTarget = Boolean(node && (
        (typeof root.contains === 'function' && root.contains(node))
        || (scroller && typeof scroller.contains === 'function' && scroller.contains(node))
        || (owner && owner.getAttribute('data-v2-instance') === instanceId)
      ))
      if (!ownsTarget && !isActiveReaderInstance(instanceId)) return
      if (key === 'Escape') {
        if (panelRef.current) {
          event.preventDefault()
          event.stopPropagation()
          closePanelFromKeyboard()
          return
        }
        if (quoteActionRef.current) {
          event.preventDefault()
          event.stopPropagation()
          dismissQuoteAction()
        }
        return
      }
      if (JUMP_CANCEL_KEYS.has(key) && typeof cancelJumpRef.current === 'function') cancelJumpRef.current()
      const typing = isTypingTarget(node)
      const insideReader = Boolean(node && typeof root.contains === 'function' && root.contains(node))
      const insideChrome = Boolean(ownsTarget && !insideReader)
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (key === 'f' || key === 'F')) {
        // Do not steal the shortcut while the user is typing in host chrome (chat, terminal, ...).
        if (typing && !insideReader && !insideChrome) return
        event.preventDefault()
        event.stopPropagation()
        openSearch()
        return
      }
      if (key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (typing) return
        event.preventDefault()
        event.stopPropagation()
        openSearch()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [openSearch, closePanelFromKeyboard, dismissQuoteAction, instanceId])

  /* 12. outside click closes the open panel (dock/panel/toast clicks are not "outside"). */
  useEffect(() => {
    if (!panel) return undefined
    const onPointerDown = event => {
      const target = event.target
      if (target && typeof target.closest === 'function' && target.closest('.v2-panel, .v2-dock, .v2-toast')) return
      setPanel(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [panel])

  /* 13. unmount cleanup for timers / rAF / classes we touched directly. */
  useEffect(() => () => {
    window.clearTimeout(jumpTimerRef.current)
    jumpTimerRef.current = 0
    window.clearTimeout(flashTimerRef.current)
    flashTimerRef.current = 0
    window.clearTimeout(hydrateIdleTimerRef.current)
    hydrateIdleTimerRef.current = 0
    window.clearTimeout(hydratePumpTimerRef.current)
    hydratePumpTimerRef.current = 0
    hydrateQueueRef.current = []
    hydrateSortedRef.current = false
    activeLockRef.current = 0
    if (progressRafRef.current) {
      window.cancelAnimationFrame(progressRafRef.current)
      progressRafRef.current = 0
    }
    const flashed = flashElRef.current
    if (flashed) flashed.classList.remove('v2-flash')
    flashElRef.current = null
  }, [])

  /* ───────────────────────────── render ───────────────────────────── */

  const empty = !hasBlocks
  const chromeReady = paneBox.width > 0
  let chrome = null
  if (typeof document !== 'undefined' && document.body) {
    const progressNode = hasBlocks && chromeReady ? createPortal(
      <div
        className="v2-progress"
        ref={progressRef}
        role="progressbar"
        aria-label={T('progress.label')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        data-v2-progress=""
        data-v2-instance={instanceId}
        data-v2-theme={theme}
        style={scopeStyle}
      >
        <div className="v2-progress-fill" ref={progressFillRef} style={{ transform: 'scaleX(0)' }} />
      </div>,
      document.body,
    ) : null
    chrome = (
      <>
        {progressNode}
        {hasBlocks && chromeReady ? (
          <FloatingDock
            onOutline={toggleOutline}
            onSearch={toggleSearch}
            onSettings={toggleSettings}
            onTheme={cycleTheme}
            onFontDown={() => stepFont(-1)}
            onFontUp={() => stepFont(1)}
            fontSize={settings.fontSize}
            paneWidth={paneWidth}
            title={title}
            theme={theme}
            t={T}
            panel={panel}
            instanceId={instanceId}
            chromeStyle={scopeStyle}
          />
        ) : null}
        {hasBlocks && chromeReady && panel === 'outline' ? (
          <OutlinePanel
            headings={headings}
            activeId={activeId}
            onSelect={handleOutlineSelect}
            onClose={closePanel}
            t={T}
            theme={theme}
            instanceId={instanceId}
            chromeStyle={scopeStyle}
          />
        ) : null}
        {hasBlocks && chromeReady && panel === 'search' ? (
          <SearchPanel
            query={query}
            onQuery={handleQuery}
            matches={matches}
            index={searchIndex}
            onNext={() => stepSearch(1)}
            onPrev={() => stepSearch(-1)}
            onSelect={handleSelectMatch}
            onClose={closePanel}
            t={T}
            theme={theme}
            blocks={blocks}
            focusSignal={focusSignal}
            instanceId={instanceId}
            chromeStyle={scopeStyle}
          />
        ) : null}
        {hasBlocks && chromeReady && panel === 'settings' ? (
          <SettingsPanel
            settings={settings}
            onChange={updateSettings}
            onReset={resetSettings}
            onClose={closePanel}
            t={T}
            theme={theme}
            instanceId={instanceId}
            chromeStyle={scopeStyle}
          />
        ) : null}
        {chromeReady && toast ? (
          <Toast key={toast.id} message={toast.message} onDone={dismissToast} theme={theme} instanceId={instanceId} chromeStyle={scopeStyle} />
        ) : null}
        {chromeReady && quoteAction ? (
          <QuoteAction
            anchor={quoteAction.anchor}
            onQuote={handleQuoteAction}
            t={T}
            theme={theme}
            instanceId={instanceId}
            chromeStyle={scopeStyle}
          />
        ) : null}
      </>
    )
  }

  return (
    <>
      <div
        ref={rootRef}
        className={'v2-reader' + (empty ? ' is-empty' : '')}
        data-v2-reader=""
        data-v2-instance={instanceId}
        data-v2-theme={theme}
        data-v2-font={settings.font}
        data-v2-empty={empty ? 'true' : undefined}
        data-v2-streaming={streaming ? 'true' : undefined}
        style={scopeStyle}
      >
        {hasBlocks ? (
          <>
            <header className="v2-hero">
              <div className="v2-title" role="heading" aria-level={1}>{title}</div>
              <div className="v2-stats">
                {stats.units > 0 ? <span className="v2-stats-item" data-v2-stat="units">{T('stats.units', { units: formatCount(stats.units) })}</span> : null}
                {stats.minutes > 0 ? <span className="v2-stats-item" data-v2-stat="minutes">{T('stats.minutes', { minutes: formatMinutes(stats.minutes) })}</span> : null}
                {headings.length > 0 ? <span className="v2-stats-item" data-v2-stat="headings">{T('stats.headings', { count: formatCount(headings.length) })}</span> : null}
                {streaming ? (
                  <span className="v2-streaming" role="status">
                    <span className="v2-streaming-dot" aria-hidden="true" />
                    {T('reader.streaming')}
                  </span>
                ) : null}
              </div>
            </header>
            <BlockList blocks={blocks} docKey={docKey} hostRef={blocksRef} metrics={estimateMetrics} />
            {!streaming ? (
              <footer className="v2-footer" aria-hidden="true">
                <span className="v2-footer-mark">{T('reader.end')}</span>
              </footer>
            ) : null}
          </>
        ) : (
          <div className="v2-empty" role="status">
            <p className="v2-empty-title">{T('reader.emptyTitle')}</p>
            <p className="v2-empty-hint">{T('reader.emptyHint')}</p>
          </div>
        )}
      </div>
      {chrome}
    </>
  )
}

export default Reader
