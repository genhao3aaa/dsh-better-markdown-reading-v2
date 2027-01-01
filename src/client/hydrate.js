/**
 * Better Markdown Reading v2 — deferred block hydration.
 *
 * parseDocument() ships code and math as inert placeholders so the initial
 * paint never pays for KaTeX or highlight.js. Reader's IntersectionObserver
 * calls hydrateBlock(el, block) once a block nears the viewport; this module
 * then typesets math (KaTeX, HTML output only) and highlights code
 * (highlight.js core + explicitly registered languages), and adds the copy UI.
 *
 * Everything is defensive: hydration never throws into React and any failed
 * formula / grammar falls back to plain text. Calls are idempotent.
 */

import katex from 'katex'
import 'katex/contrib/mhchem' // \ce{}, \pu{} chemistry formulas (mhchem)
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import json from 'highlight.js/lib/languages/json'
import bash from 'highlight.js/lib/languages/bash'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import markdown from 'highlight.js/lib/languages/markdown'
import cpp from 'highlight.js/lib/languages/cpp'
import c from 'highlight.js/lib/languages/c'
import java from 'highlight.js/lib/languages/java'
import go from 'highlight.js/lib/languages/go'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import yaml from 'highlight.js/lib/languages/yaml'
import diff from 'highlight.js/lib/languages/diff'
import { ensureVendorCss } from './vendor-css.js'

// ─────────────────────────────────────────────────────────────────────────────
// highlight.js registration (explicit, tree-shakeable; unknown lang -> plain)
// ─────────────────────────────────────────────────────────────────────────────

const REGISTERED = [
  ['javascript', javascript],
  ['typescript', typescript],
  ['python', python],
  ['json', json],
  ['bash', bash],
  ['xml', xml],
  ['css', css],
  ['markdown', markdown],
  ['cpp', cpp],
  ['c', c],
  ['java', java],
  ['go', go],
  ['rust', rust],
  ['sql', sql],
  ['yaml', yaml],
  ['diff', diff],
]

for (let i = 0; i < REGISTERED.length; i++) {
  try { hljs.registerLanguage(REGISTERED[i][0], REGISTERED[i][1]) } catch (_) { /* keep the rest */ }
}

/** Common fence info aliases -> registered highlight.js language ids. */
const LANG_ALIASES = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  py: 'python', python3: 'python',
  sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', shellscript: 'bash',
  html: 'xml', xhtml: 'xml', svg: 'xml', htm: 'xml', vue: 'xml',
  md: 'markdown', mkd: 'markdown', mdx: 'markdown',
  h: 'c', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', 'h++': 'cpp',
  golang: 'go', rs: 'rust', yml: 'yaml', patch: 'diff',
  jsonc: 'json', json5: 'json',
  scss: 'css', less: 'css', postcss: 'css',
  text: '', plaintext: '', plain: '', txt: '', none: '',
}

function resolveLanguage(lang) {
  if (!lang) return ''
  let key = String(lang).toLowerCase().trim()
  if (!key) return ''
  if (Object.prototype.hasOwnProperty.call(LANG_ALIASES, key)) key = LANG_ALIASES[key]
  if (!key) return ''
  try { return hljs.getLanguage(key) ? key : '' } catch (_) { return '' }
}

/** Highlight raw code; returns HTML string or null for plain/unknown/failure. */
function highlightCode(raw, lang) {
  const canonical = resolveLanguage(lang)
  if (!canonical) return null
  try {
    return hljs.highlight(raw, { language: canonical, ignoreIllegals: true }).value
  } catch (_) {
    return null
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Math hydration
// ─────────────────────────────────────────────────────────────────────────────

const KATEX_OPTIONS = {
  throwOnError: true,
  strict: 'ignore',
  trust: false,
  output: 'html', // HTML only: ~half the DOM nodes of htmlAndMathml; aria-label keeps the TeX readable
  // Lightweight package compatibility so common notes port cleanly to KaTeX.
  // \label/\eqref/\ref are no-ops or textual refs (no cross-reference index).
  macros: {
    '\\RR': '\\mathbb{R}', '\\NN': '\\mathbb{N}', '\\ZZ': '\\mathbb{Z}',
    '\\R': '\\mathbb{R}', '\\N': '\\mathbb{N}', '\\Z': '\\mathbb{Z}',
    '\\C': '\\mathbb{C}', '\\Q': '\\mathbb{Q}',
    '\\label': '\\phantom{#1}', '\\eqref': '(\\text{#1})', '\\ref': '\\text{#1}',
    '\\nonumber': '', '\\notag': '',
    '\\bm': '\\boldsymbol{#1}', '\\degree': '^{\\circ}',
  },
}

/**
 * Normalize compatibility shorthands that show up in exported chemistry notes
 * but are not built-in TeX/KaTeX commands. `\heat` above a reaction arrow is
 * the standard heating shorthand, so render it as Δ. A negative lookahead keeps
 * longer command names (e.g. `\heating`) untouched. The same normalization is
 * used when quoting formulas so the host chat can render them too.
 * @param {string} tex authored TeX
 * @returns {string} TeX that KaTeX and the host chat parser understand
 */
export function normalizeCompatibilityTex(tex) {
  return String(tex == null ? '' : tex).replace(/\\heat(?![A-Za-z])/g, '\\Delta')
}

// Some notes contain slightly malformed TeX that MathJax/generic LaTeX engines
// accept. KaTeX is stricter; on a parse error retry after two safe repairs:
//  - double superscript with a prime: F^-'  -> F^{-'}
//  - raw "_" inside \text{...}:        \text{PbI_2} -> \text{PbI\_2}
export function repairMathTex(tex) {
  let out = String(tex)
  out = out.replace(/\^([0-9]+|\\?[A-Za-z]+|[+\-])'/g, "^{$1'}")
  out = out.replace(/\\text\{([^{}]*)\}/g, (m, inner) => '\\text{' + inner.replace(/(^|[^\\])_/g, '$1\\_') + '}')
  return out
}

function hydrateMathNode(node) {
  if (!node || node.classList.contains('is-hydrated')) return
  const tex = node.getAttribute('data-v2-tex')
  const displayMode = node.classList.contains('v2-math-block') || node.getAttribute('data-v2-display') === '1'
  if (typeof tex !== 'string' || tex === '') {
    node.classList.add('is-hydrated', 'v2-math-fallback')
    return
  }
  const renderTex = normalizeCompatibilityTex(tex)
  const options = Object.assign({}, KATEX_OPTIONS, { displayMode })
  const finish = repaired => {
    node.classList.add('is-hydrated')
    if (repaired) { try { node.setAttribute('data-v2-repaired', '1') } catch (_) {} }
    try {
      node.setAttribute('role', 'math')
      node.setAttribute('aria-label', tex)
    } catch (_) {}
    scheduleMathFit(node)
  }
  try {
    katex.render(renderTex, node, options)
    finish(false)
  } catch (_) {
    let fixed = ''
    try { fixed = repairMathTex(renderTex) } catch (__) {}
    if (fixed && fixed !== renderTex) {
      try {
        katex.render(fixed, node, options)
        finish(true)
        return
      } catch (__) {}
    }
    try {
      node.classList.remove('is-wide')
      node.textContent = tex
      node.classList.add('is-hydrated', 'v2-math-fallback')
    } catch (__) {}
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Code hydration + copy button
// ─────────────────────────────────────────────────────────────────────────────

const COPIED_RESET_MS = 1400

function showCopyState(button, ok) {
  if (!button) return
  try {
    if (button.__v2CopyTimer) { clearTimeout(button.__v2CopyTimer); button.__v2CopyTimer = 0 }
    button.classList.toggle('is-copied', !!ok)
    button.textContent = ok ? 'Copied' : 'Copy'
    button.__v2CopyTimer = setTimeout(function () {
      button.__v2CopyTimer = 0
      try {
        button.classList.remove('is-copied')
        button.textContent = 'Copy'
      } catch (_) {}
    }, COPIED_RESET_MS)
  } catch (_) {}
}

/** Fallback copy for non-secure contexts / missing async clipboard API. */
function legacyCopy(text) {
  try {
    if (typeof document === 'undefined' || !document.body) return false
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '0'
    area.style.left = '-9999px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    try { area.focus(); area.select() } catch (_) {}
    try { area.setSelectionRange(0, area.value.length) } catch (_) {}
    let ok = false
    try { ok = document.execCommand('copy') } catch (_) { ok = false }
    try { document.body.removeChild(area) } catch (_) {}
    return !!ok
  } catch (_) {
    return false
  }
}

function copyCode(raw, button) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      let promise = null
      try { promise = navigator.clipboard.writeText(raw) } catch (_) { promise = null }
      if (promise && typeof promise.then === 'function') {
        promise.then(function () { showCopyState(button, true) }, function () { showCopyState(button, legacyCopy(raw)) })
        return
      }
    }
    showCopyState(button, legacyCopy(raw))
  } catch (_) {
    try { showCopyState(button, false) } catch (__) {}
  }
}

function hydrateCodeBlock(pre, block) {
  if (!pre || pre.hasAttribute('data-v2-code-hydrated')) return
  const code = pre.querySelector('code.v2-code-raw') || pre.querySelector('code')
  if (!code) {
    try { pre.setAttribute('data-v2-code-hydrated', '1') } catch (_) {}
    return
  }
  // Raw text is available before highlighting and stays identical afterwards
  // (highlight.js only wraps it in spans), so capture it for the clipboard.
  const raw = code.textContent == null ? '' : code.textContent
  let lang = pre.getAttribute('data-v2-lang') || ''
  if (!lang && block && block.type === 'code' && block.lang) lang = block.lang
  lang = String(lang || '').trim().toLowerCase()

  try {
    const highlighted = highlightCode(raw, lang)
    if (highlighted != null) {
      code.innerHTML = highlighted
      code.classList.add('hljs')
    }
  } catch (_) { /* plain raw code remains */ }

  if (lang) {
    try {
      if (!pre.querySelector('.v2-code-lang')) {
        const label = document.createElement('span')
        label.className = 'v2-code-lang'
        label.textContent = lang
        pre.appendChild(label)
      }
    } catch (_) {}
  }

  try {
    if (!pre.querySelector('.v2-copy')) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'v2-copy'
      button.setAttribute('aria-label', 'Copy code')
      button.textContent = 'Copy'
      button.addEventListener('click', function () { copyCode(raw, button) })
      pre.appendChild(button)
    }
  } catch (_) {}

  try { pre.setAttribute('data-v2-code-hydrated', '1') } catch (_) {}
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

const HYDRATED_ATTR = 'data-v2-hydrated'

/**
 * Typeset every inert math placeholder inside `root` (a block wrapper or the
 * outline panel's nav). Idempotent and guarded; returns how many nodes changed.
 * Used by the outline, whose headings live outside `.v2-reader` and therefore
 * never pass through the article IntersectionObserver queue.
 * @param {Element} root container whose `.v2-math-inline`/`.v2-math-block` descendants need typesetting
 * @returns {number} number of math placeholders hydrated in this call
 */
export function hydrateMath(root) {
  if (!root || root.nodeType !== 1) return 0
  try { ensureVendorCss() } catch (_) {}
  let nodes = null
  try { nodes = root.querySelectorAll('.v2-math-block, .v2-math-inline') } catch (_) { nodes = null }
  if (!nodes) return 0
  let changed = 0
  for (let i = 0; i < nodes.length; i++) {
    try {
      if (nodes[i].classList.contains('is-hydrated')) continue
      hydrateMathNode(nodes[i])
      changed += 1
    } catch (_) { /* a formula must never break its container */ }
  }
  return changed
}

/**
 * True once hydrateBlock() has completed for this wrapper. Also tolerates
 * React replacing the wrapper's innerHTML: if unhydrated math/code nodes are
 * present again, the block is reported as not hydrated so Reader re-observes it.
 */
export function isBlockHydrated(el) {
  try {
    if (!el || el.nodeType !== 1) return false
    if (!el.hasAttribute(HYDRATED_ATTR)) return false
    if (el.querySelector('.v2-math-block:not(.is-hydrated), .v2-math-inline:not(.is-hydrated), pre.v2-code:not([data-v2-code-hydrated])')) return false
    return true
  } catch (_) {
    return false
  }
}

/**
 * Hydrate every math placeholder + code block inside a block wrapper.
 * Idempotent; never throws; safe to call on plain blocks (no math/code).
 * @param {Element} el block wrapper (`.v2-block`)
 * @param {object} [block] parsed block object (used as a lang fallback)
 * @returns {boolean} true when the block is (now) hydrated
 */
export function hydrateBlock(el, block) {
  if (!el || el.nodeType !== 1) return false
  try {
    if (isBlockHydrated(el)) return true
    hydrateMath(el)

    let codeNodes = null
    try { codeNodes = el.querySelectorAll('pre.v2-code') } catch (_) { codeNodes = null }
    if (codeNodes) {
      for (let i = 0; i < codeNodes.length; i++) {
        try { hydrateCodeBlock(codeNodes[i], block) } catch (_) {}
      }
    }

    el.setAttribute(HYDRATED_ATTR, '1')
    return true
  } catch (_) {
    try { el.setAttribute(HYDRATED_ATTR, '1') } catch (__) {}
    return false
  }
}

export default { hydrateBlock, hydrateMath, isBlockHydrated }

// ─────────────────────────────────────────────────────────────────────────────
// Inline math fit: opt-in scrollbars
// ─────────────────────────────────────────────────────────────────────────────
// Inline math is shrink-to-fit, so a few pixels of italic overhang used to make
// every short formula look like a horizontal scroller. Keep ordinary formulas
// overflow:visible (no scrollbar) and add .is-wide only when content really
// exceeds the available line width by more than the tolerance.
//
// Measurement is batched into one read pass + one write pass in a single rAF:
// doing scrollWidth/clientWidth synchronously per formula inside a hydration
// slice forces a layout and showed up as 100ms+ slices on long notes.
const pendingMathFit = new Set()
let mathFitRaf = 0

function applyMathFitBatch(nodes) {
  const measured = []
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (!node || !node.isConnected) continue
    try { measured.push([node, node.scrollWidth - node.clientWidth]) } catch (_) {}
  }
  for (let i = 0; i < measured.length; i++) {
    try { measured[i][0].classList.toggle('is-wide', measured[i][1] > 6) } catch (_) {}
  }
}

function flushMathFit() {
  mathFitRaf = 0
  const nodes = Array.from(pendingMathFit)
  pendingMathFit.clear()
  applyMathFitBatch(nodes)
}

function scheduleMathFit(node) {
  if (!node || !node.classList || !node.classList.contains('v2-math-inline')) return
  pendingMathFit.add(node)
  if (mathFitRaf) return
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    mathFitRaf = window.requestAnimationFrame(flushMathFit)
  } else {
    mathFitRaf = setTimeout(flushMathFit, 30)
  }
}

/** Re-evaluate inline math overflow after a pane/font/width change. */
export function refreshMathFit(root) {
  const scope = root || (typeof document !== 'undefined' ? document : null)
  if (!scope || typeof scope.querySelectorAll !== 'function') return
  applyMathFitBatch(Array.from(scope.querySelectorAll('.v2-math-inline')))
}
