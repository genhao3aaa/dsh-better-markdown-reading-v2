/**
 * Better Markdown Reading v2 — Markdown parser.
 *
 * Pure, synchronous, dependency-light (markdown-it only). A single
 * markdown-it instance is reused for every document. parseDocument() turns
 * raw text into editable-friendly top-level blocks (each rendered to HTML
 * independently), outline headings, plain searchable text and reading stats.
 *
 * Rules enforced here:
 *  - html: false (raw HTML is escaped, never injected). The only recognized
 *    raw HTML is an empty pure <a id/name="…"></a> anchor, which becomes an
 *    invisible jump target; linkify: true, typographer: false, breaks: false.
 *  - Code fences and $...$ / $$...$$ math become inert placeholders that
 *    hydrate.js typesets/highlights later, only when a block scrolls near.
 *  - Leading YAML frontmatter is stripped (README/docs metadata, not content).
 *  - Never throws: any unexpected parser failure degrades to escaped text.
 */

import MarkdownIt from 'markdown-it'
import { resolveImageDestination } from './images.js'

// ─────────────────────────────────────────────────────────────────────────────
// Small, allocation-light helpers
// ─────────────────────────────────────────────────────────────────────────────

function zeroStats() {
  return { words: 0, cjk: 0, units: 0, minutes: 0 }
}

const HTML_ESCAPE_RE = /[&<>]/g
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

/** Escape text for use inside HTML text nodes. Quotes are left alone (faster, valid). */
function escapeHtml(value) {
  return String(value).replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPES[ch])
}

const ATTR_ESCAPE_RE = /[&"<>]/g
const ATTR_ESCAPES = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }

/** Escape a value for a double-quoted HTML attribute; collapse newlines to spaces. */
function escapeAttr(value) {
  return String(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(ATTR_ESCAPE_RE, (ch) => ATTR_ESCAPES[ch])
}

function collapseWhitespace(value) {
  return String(value).replace(/\s+/g, ' ').trim()
}

/** markdown-it appends one newline to block code content; keep the real code intact. */
function stripTrailingNewline(value) {
  const text = value == null ? '' : String(value)
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

// ─────────────────────────────────────────────────────────────────────────────
// Document anchors and in-page links
// ─────────────────────────────────────────────────────────────────────────────

// A pure, empty anchor: <a id="…"></a>, <a name="…"></a>, both attributes, or
// a self-closing form. Only the id/name attribute(s) are accepted; href,
// event handlers, styling, classes and non-empty contents all stay escaped
// text because they are ordinary raw HTML under html:false.
const ANCHOR_OPEN_RE = /^<a(?=[\s/>])((?:\s+[a-zA-Z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/i
const ANCHOR_CLOSE_RE = /^\s*<\/a\s*>/i
const ANCHOR_ATTR_RE = /\s+([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
const ANCHOR_ID_RE = /^[^\s"'<>&`=]+$/u

/** Parse one pure empty anchor at src[pos], or return null without consuming. */
function parsePureAnchor(src, pos) {
  if (src.charCodeAt(pos) !== 0x3c) return null
  const opening = ANCHOR_OPEN_RE.exec(src.slice(pos))
  if (!opening) return null
  let end = pos + opening[0].length
  if (opening[2] !== '/') {
    const closing = ANCHOR_CLOSE_RE.exec(src.slice(end))
    if (!closing) return null
    end += closing[0].length
  }

  let id = ''
  let sawId = false
  let sawName = false
  let covered = 0
  const attrs = opening[1]
  ANCHOR_ATTR_RE.lastIndex = 0
  let attr
  while ((attr = ANCHOR_ATTR_RE.exec(attrs)) !== null) {
    if (attr.index !== covered) return null
    covered = attr.index + attr[0].length
    const name = attr[1].toLowerCase()
    if (name !== 'id' && name !== 'name') return null
    if (name === 'id' ? sawId : sawName) return null
    if (name === 'id') sawId = true
    else sawName = true
    const value = attr[2] !== undefined ? attr[2] : attr[3] !== undefined ? attr[3] : attr[4] !== undefined ? attr[4] : ''
    if (!value || value.length > 200 || !ANCHOR_ID_RE.test(value)) return null
    if (name === 'id' || !id) id = value
  }
  if (!id || covered !== attrs.length) return null
  return { id, length: end - pos }
}

function anchorInlineRule(state, silent) {
  if (state.src.charCodeAt(state.pos) !== 0x3c) return false
  const anchor = parsePureAnchor(state.src, state.pos)
  if (!anchor) return false
  if (!silent) {
    const token = state.push('doc_anchor', 'span', 0)
    token.meta = { id: anchor.id }
  }
  state.pos += anchor.length
  return true
}

function anchorSpanHtml(id) {
  return '<span class="v2-anchor" id="' + escapeAttr(id) + '" data-v2-anchor="1" aria-hidden="true"></span>'
}

/** Return the inline token when a paragraph contains only anchor spans/whitespace. */
function anchorOnlyInline(tokens, start, end) {
  if (!tokens[start] || tokens[start].type !== 'paragraph_open') return null
  let inline = null
  for (let k = start; k <= end; k += 1) {
    const token = tokens[k]
    if (token.type === 'inline') {
      if (inline) return null
      inline = token
    } else if (token.type !== 'paragraph_open' && token.type !== 'paragraph_close') {
      return null
    }
  }
  if (!inline || !Array.isArray(inline.children) || inline.children.length === 0) return null
  let anchors = 0
  for (const child of inline.children) {
    if (child.type === 'doc_anchor') {
      anchors += 1
      continue
    }
    if (child.type === 'text' || child.type === 'text_special' || child.type === 'softbreak' || child.type === 'hardbreak') {
      if (String(child.content || '').trim() === '') continue
    }
    return null
  }
  return anchors > 0 ? inline : null
}

/**
 * Decode a hash-only link target. Returns null for external/other links, ''
 * for a bare '#' (top of the document), otherwise the fragment id.
 */
function internalAnchorId(href) {
  if (typeof href !== 'string' || href.length === 0 || href.charCodeAt(0) !== 0x23) return null
  if (href.length === 1) return ''
  try {
    return decodeURIComponent(href.slice(1))
  } catch (_error) {
    return href.slice(1)
  }
}

/** Whether a whole source line consists only of pure empty anchor tags. */
function pureAnchorLine(line) {
  const text = line.trim()
  if (!text) return false
  let pos = 0
  let count = 0
  while (pos < text.length) {
    while (pos < text.length && /\s/.test(text[pos])) pos += 1
    if (pos >= text.length) break
    const anchor = parsePureAnchor(text, pos)
    if (!anchor) return false
    pos += anchor.length
    count += 1
  }
  return count > 0
}

/**
 * Give standalone pure-anchor lines their own paragraph. Without a blank line
 * before them (common right after a TOC or bullet list), CommonMark would
 * absorb the anchor into the preceding list item, so a table-of-contents jump
 * would land on the whole list instead of the section heading. Fenced and
 * indented code keeps its literal text.
 */
function isolateAnchorLines(src) {
  const lower = src.toLowerCase()
  if (!lower.includes('<a')) return src
  const lines = src.split('\n')
  const out = []
  let fence = null
  let changed = false
  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx]
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const fenceMatch = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[2]
      if (!fence) {
        fence = { char: marker[0], length: marker.length }
      } else if (marker[0] === fence.char && marker.length >= fence.length && fenceMatch[3].trim() === '') {
        fence = null
      }
      out.push(raw)
      continue
    }
    if (!fence && !/^(?: {4}|\t)/.test(line) && pureAnchorLine(line)) {
      if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('')
      out.push(line.trim())
      if (idx + 1 < lines.length && lines[idx + 1].trim() !== '') out.push('')
      changed = true
      continue
    }
    out.push(raw)
  }
  return changed ? out.join('\n') : src
}

/** First word of a fence info string, lower-cased (e.g. 'TypeScript title=x' -> 'typescript'). */
function normalizeLang(info) {
  const s = String(info == null ? '' : info).trim()
  if (!s) return ''
  let first = s.split(/\s+/)[0].toLowerCase()
  // Accept fence info like {.js} or language-js as a courtesy.
  if (first.startsWith('{') && first.endsWith('}')) first = first.slice(1, -1)
  if (first.startsWith('.')) first = first.slice(1)
  if (first.startsWith('language-')) first = first.slice(9)
  return first
}

/**
 * Strip leading YAML frontmatter (--- ... --- / ...). Only a document that
 * starts on its very first line with a `---` delimiter is treated as YAML;
 * everything up to and including the closing delimiter line is removed.
 */
function stripFrontmatter(source) {
  let s = source
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  if (!/^---[ \t]*\r?\n/.test(s)) return s
  const closeRe = /^(?:---|\.\.\.)[ \t]*\r?$/gm
  const firstNl = s.indexOf('\n')
  if (firstNl < 0) return s
  closeRe.lastIndex = firstNl + 1
  const match = closeRe.exec(s)
  if (!match) return s
  let end = match.index + match[0].length
  if (s.charCodeAt(end) === 0x0d) end++
  if (s.charCodeAt(end) === 0x0a) end++
  return s.slice(end)
}

// ─────────────────────────────────────────────────────────────────────────────
// markdown-it instance (single instance reused for every parse)
// ─────────────────────────────────────────────────────────────────────────────

const md = new MarkdownIt({
  html: false,
  xhtmlOut: false,
  breaks: false,
  langPrefix: 'language-',
  linkify: true,
  typographer: false,
})

// ── Block math: $$ ... $$ (single or multi-line) ─────────────────────────────
// Scans line by line using bMarks/eMarks/tShift so it behaves correctly inside
// blockquotes and list items (where state.src still contains the full document).
function mathBlockRule(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  const startPos = state.bMarks[startLine] + state.tShift[startLine]
  const firstEnd = state.eMarks[startLine]
  if (startPos + 1 >= firstEnd) return false
  if (state.src.charCodeAt(startPos) !== 0x24 || state.src.charCodeAt(startPos + 1) !== 0x24) return false

  let closeLine = -1
  let closePos = -1
  let line = startLine
  let searchFrom = startPos + 2
  while (line < endLine) {
    const lineStart = line === startLine ? startPos : state.bMarks[line] + state.tShift[line]
    const lineEnd = state.eMarks[line]
    let idx = state.src.indexOf('$$', searchFrom)
    while (idx !== -1 && idx + 1 < lineEnd) {
      if (idx < lineStart) { idx = state.src.indexOf('$$', lineStart); continue }
      let backslashes = 0
      for (let k = idx - 1; k >= lineStart && state.src.charCodeAt(k) === 0x5c; k--) backslashes++
      if ((backslashes & 1) === 0) { closePos = idx; closeLine = line; break }
      idx = state.src.indexOf('$$', idx + 2)
    }
    if (closePos !== -1) break
    line++
    if (line >= endLine) break
    searchFrom = state.bMarks[line] + state.tShift[line]
  }
  if (closePos === -1) return false

  // The closing delimiter must end its line; otherwise let the paragraph/inline
  // math fallback deal with it rather than silently dropping trailing text.
  const tail = state.src.slice(closePos + 2, state.eMarks[closeLine])
  if (tail.trim() !== '') return false

  let content = ''
  if (closeLine === startLine) {
    content = state.src.slice(startPos + 2, closePos)
  } else {
    const parts = [state.src.slice(startPos + 2, firstEnd)]
    for (let l = startLine + 1; l < closeLine; l++) {
      parts.push(state.src.slice(state.bMarks[l] + state.tShift[l], state.eMarks[l]))
    }
    parts.push(state.src.slice(state.bMarks[closeLine] + state.tShift[closeLine], closePos))
    content = parts.join('\n')
  }
  content = content.trim()
  if (!content) return false
  if (silent) return true

  const token = state.push('math_block', 'math', 0)
  token.block = true
  token.content = content
  token.markup = '$$'
  token.map = [startLine, closeLine + 1]
  state.line = closeLine + 1
  return true
}

// ── Inline math: $...$ (and $$...$$ when it appears inside a paragraph) ───────
function mathInlineRule(state, silent) {
  const src = state.src
  const pos = state.pos
  const max = state.posMax
  if (pos + 1 >= max || src.charCodeAt(pos) !== 0x24) return false

  // $$ ... $$ inside inline content: render as a display-style inline placeholder.
  if (src.charCodeAt(pos + 1) === 0x24) {
    const start = pos + 2
    let search = start
    let end = -1
    while (search < max) {
      const idx = src.indexOf('$$', search)
      if (idx === -1 || idx + 1 >= max) break
      let backslashes = 0
      for (let k = idx - 1; k >= start && src.charCodeAt(k) === 0x5c; k--) backslashes++
      if ((backslashes & 1) === 0 && src.slice(start, idx).trim() !== '') { end = idx; break }
      search = idx + 2
    }
    if (end === -1) return false
    const tex = src.slice(start, end).trim()
    if (!tex) return false
    if (!silent) {
      const token = state.push('math_inline_display', 'math', 0)
      token.content = tex
      token.markup = '$$'
    }
    state.pos = end + 2
    return true
  }

  // Two shapes are accepted:
  //  * tight:  $x^2$ — same strict rules as before (single line, closing must
  //    hug content, not followed by a digit) so "$5 and $10. inline $x$2"
  //    stays plain text.
  //  * padded: $ x^2 $ — spaces inside the delimiters are allowed and may
  //    wrap onto a second soft line (still inside one paragraph). This is
  //    what Typora/Pandoc-ish exports commonly produce.
  const next = src.charCodeAt(pos + 1)
  const padded = next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d || next === 0x24
  let end = -1
  for (let i = pos + 1; i < max; i++) {
    const ch = src.charCodeAt(i)
    if (!padded && (ch === 0x0a || ch === 0x0d)) break
    if (ch === 0x5c) { i++; continue } // skip escaped character
    if (ch !== 0x24) continue
    const after = i + 1 < max ? src.charCodeAt(i + 1) : 0
    if (after === 0x24) { i++; continue } // do not break a $$ pair apart
    if (after >= 0x30 && after <= 0x39) break // avoid '$x$2' currency-ish cases
    if (!padded) {
      const prev = src.charCodeAt(i - 1)
      if (prev === 0x20 || prev === 0x09) break // tight closing must hug content
    }
    end = i
    break
  }
  if (end === -1) return false
  const tex = src.slice(pos + 1, end).trim()
  if (!tex) return false
  if (!silent) {
    const token = state.push('math_inline', 'math', 0)
    token.content = tex
    token.markup = '$'
  }
  state.pos = end + 1
  return true
}

// ── Extended math delimiters: \(...\), \[...\], $ ... $ blocks, environments ─
// Pandoc/Typora/MathJax-style notes commonly use these in addition to $...$
// and $$...$$. They all produce the same math placeholder tokens, so lazy
// KaTeX hydration, search, reading stats and the no-eager-typeset rule stay
// unchanged. None of these rules run inside fenced code (block rules sit
// before the fence rule) or inline code spans (inline rule sits before escape;
// backticks consume their content before inline math can see it).

function countBackslashesBefore(src, index, min) {
  let count = 0
  for (let k = index - 1; k >= min && src.charCodeAt(k) === 0x5c; k--) count++
  return count
}

// \( ... \) inline and \[ ... \] display. Must be registered before the
// markdown-it escape rule, otherwise "\(" is turned into a literal "(".
function mathDelimitedInlineRule(state, silent) {
  const src = state.src
  const pos = state.pos
  const max = state.posMax
  if (pos + 1 >= max || src.charCodeAt(pos) !== 0x5c) return false
  const opener = src.charCodeAt(pos + 1)
  let close = ''
  let display = false
  if (opener === 0x28) {
    close = '\\)'
  } else if (opener === 0x5b) {
    close = '\\]'
    display = true
  } else {
    return false
  }
  const start = pos + 2
  let end = src.indexOf(close, start)
  while (end !== -1 && end < max) {
    if ((countBackslashesBefore(src, end, start) & 1) === 0) break
    end = src.indexOf(close, end + 2)
  }
  if (end === -1 || end >= max) return false
  const tex = src.slice(start, end).trim()
  if (!tex) return false
  if (!silent) {
    const token = state.push(display ? 'math_inline_display' : 'math_inline', 'math', 0)
    token.content = tex
    token.markup = display ? '\\[' : '\\('
    if (display) token.meta = { display: true }
  }
  state.pos = end + 2
  return true
}

// \[ ... \] display math at the start of a line (may span lines).
function mathBracketBlockRule(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  const src = state.src
  const startPos = state.bMarks[startLine] + state.tShift[startLine]
  const firstEnd = state.eMarks[startLine]
  if (startPos + 1 >= firstEnd) return false
  if (src.charCodeAt(startPos) !== 0x5c || src.charCodeAt(startPos + 1) !== 0x5b) return false

  let closeLine = -1
  let closePos = -1
  let line = startLine
  let searchFrom = startPos + 2
  while (line < endLine) {
    const lineStart = line === startLine ? startPos + 2 : state.bMarks[line] + state.tShift[line]
    const lineEnd = state.eMarks[line]
    let idx = src.indexOf('\\]', Math.max(searchFrom, lineStart))
    while (idx !== -1 && idx < lineEnd) {
      if ((countBackslashesBefore(src, idx, lineStart) & 1) === 0) {
        closePos = idx
        closeLine = line
        break
      }
      idx = src.indexOf('\\]', idx + 2)
    }
    if (closePos !== -1) break
    line++
    if (line < endLine) searchFrom = state.bMarks[line] + state.tShift[line]
  }
  if (closePos === -1) return false
  if (src.slice(closePos + 2, state.eMarks[closeLine]).trim() !== '') return false
  let tex = ''
  if (closeLine === startLine) {
    tex = src.slice(startPos + 2, closePos).trim()
  } else {
    // Slice line by line so blockquote/list prefixes (" > ") are stripped.
    const parts = [src.slice(startPos + 2, firstEnd)]
    for (let l = startLine + 1; l < closeLine; l++) {
      parts.push(src.slice(state.bMarks[l] + state.tShift[l], state.eMarks[l]))
    }
    parts.push(src.slice(state.bMarks[closeLine] + state.tShift[closeLine], closePos))
    tex = parts.join('\n').trim()
  }
  if (!tex) return false
  if (silent) return true

  const token = state.push('math_block', 'math', 0)
  token.block = true
  token.content = tex
  token.markup = '\\['
  token.map = [startLine, closeLine + 1]
  state.line = closeLine + 1
  return true
}

function hasUnescapedDollar(text) {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0x5c) { i++; continue }
    if (text.charCodeAt(i) === 0x24) return true
  }
  return false
}

// Return the content before a trailing closing "$" (or "" for a lone "$"),
// or null when the line does not end with an unescaped single dollar.
function dollarLineContent(text) {
  const t = text.replace(/[ \t\r]+$/, '')
  if (!t.endsWith('$') || t.endsWith('$$')) return null
  let backslashes = 0
  for (let k = t.length - 2; k >= 0 && t.charCodeAt(k) === 0x5c; k--) backslashes++
  if ((backslashes & 1) === 1) return null
  return t.slice(0, -1).trim()
}

// Typora-style single-dollar display block:
//   $  first formula line
//   next line
//   $
// (also the common "$" alone on the opening line). Closing is tolerated at
// the end of the last content line ("... = 1 $"). Blank lines abort the
// scan, which keeps a stray "$" from swallowing unrelated prose.
function mathDollarBlockRule(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  const src = state.src
  const startPos = state.bMarks[startLine] + state.tShift[startLine]
  const firstEnd = state.eMarks[startLine]
  if (startPos >= firstEnd) return false
  if (src.charCodeAt(startPos) !== 0x24) return false
  if (startPos + 1 < firstEnd && src.charCodeAt(startPos + 1) === 0x24) return false // $$ handled elsewhere
  const firstText = src.slice(startPos + 1, firstEnd)
  // "$x$ ..." at line start is inline math; leave it to the inline rule.
  // A tight opening without a same-line closing dollar may still open a
  // multi-line block ("$2\\mathrm{Fe^{3+}}+...\\n$"), which some exports emit.
  if (firstText !== '' && !/^[ \t]/.test(firstText) && hasUnescapedDollar(firstText)) return false

  const opening = firstText.trim()
  const parts = []
  let closeLine = -1
  if (opening !== '') {
    const sameLine = dollarLineContent(firstText)
    if (sameLine === '') return false // "$ $" is empty math; leave it alone
    if (sameLine !== null) {
      if (!sameLine) return false
      parts.push(sameLine)
      closeLine = startLine
    } else {
      parts.push(opening)
    }
  }
  if (closeLine === -1) {
    let line = startLine + 1
    for (; line < endLine; line++) {
      const ls = state.bMarks[line] + state.tShift[line]
      const le = state.eMarks[line]
      const text = src.slice(ls, le)
      const t = text.trim()
      if (t === '') return false
      if (t === '$') {
        closeLine = line
        break
      }
      const before = dollarLineContent(t)
      if (before !== null) {
        if (before) parts.push(before)
        closeLine = line
        break
      }
      parts.push(t)
    }
  }
  if (closeLine === -1) return false
  const tex = parts.join('\n').trim()
  if (!tex) return false
  if (silent) return true

  const token = state.push('math_block', 'math', 0)
  token.block = true
  token.content = tex
  token.markup = '$'
  token.map = [startLine, closeLine + 1]
  state.line = closeLine + 1
  return true
}

// Bare display environments: \begin{equation} ... \end{equation}, align,
// gather, alignat, etc. KaTeX supports most amsmath display environments;
// multline/eqnarray are mapped to KaTeX's gathered/aligned equivalents and
// displaymath/math simply drop their wrapper. Unknown environments stay text.
const MATH_ENV_NAMES = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*',
  'gather', 'gather*', 'gathered', 'multline', 'multline*', 'flalign', 'flalign*',
  'eqnarray', 'eqnarray*', 'displaymath', 'math', 'aligned', 'alignedat',
  'split', 'cases', 'dcases', 'array', 'darray', 'matrix', 'pmatrix', 'bmatrix',
  'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'CD',
])

function wrapMathEnvironment(env, body) {
  if (env === 'displaymath' || env === 'math') return body
  if (/^multline\*?$/.test(env)) return '\\begin{gathered}' + body + '\\end{gathered}'
  if (/^(eqnarray|flalign)\*?$/.test(env)) return '\\begin{aligned}' + body + '\\end{aligned}'
  return '\\begin{' + env + '}' + body + '\\end{' + env + '}'
}

function mathEnvBlockRule(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  const src = state.src
  const startPos = state.bMarks[startLine] + state.tShift[startLine]
  const firstEnd = state.eMarks[startLine]
  if (startPos + 6 >= firstEnd) return false
  if (src.charCodeAt(startPos) !== 0x5c) return false // backslash
  const m = /^\\begin\{([A-Za-z*]+)\}/.exec(src.slice(startPos, firstEnd))
  if (!m) return false
  const env = m[1]
  if (!MATH_ENV_NAMES.has(env)) return false
  const openTag = m[0]
  const endTag = '\\end{' + env + '}'
  const bodyStart = startPos + openTag.length
  const endPos = src.indexOf(endTag, bodyStart)
  if (endPos === -1) return false
  const lineEndIdx = src.indexOf('\n', endPos)
  const tailEnd = lineEndIdx === -1 ? src.length : lineEndIdx
  if (src.slice(endPos + endTag.length, tailEnd).replace(/\r$/, '').trim() !== '') return false

  let closeLine = startLine
  for (let k = startPos; k < endPos + endTag.length; k++) {
    if (src.charCodeAt(k) === 0x0a) closeLine++
  }
  let body
  if (closeLine === startLine) {
    body = src.slice(bodyStart, endPos).trim()
  } else {
    // Slice line by line so blockquote/list prefixes (" > ") are stripped.
    const parts = [src.slice(bodyStart, state.eMarks[startLine])]
    for (let l = startLine + 1; l < closeLine; l++) {
      parts.push(src.slice(state.bMarks[l] + state.tShift[l], state.eMarks[l]))
    }
    const closeLineStart = state.bMarks[closeLine] + state.tShift[closeLine]
    parts.push(src.slice(closeLineStart, endPos))
    body = parts.join('\n').trim()
  }
  if (!body) return false
  if (silent) return true

  const token = state.push('math_block', 'math', 0)
  token.block = true
  token.content = wrapMathEnvironment(env, body)
  token.markup = openTag
  token.map = [startLine, closeLine + 1]
  state.line = closeLine + 1
  return true
}

// ── GFM-style task list checkboxes ────────────────────────────────────────────
/** Add a class to a markdown-it token without duplicating it. */
function addTokenClass(token, cls) {
  const existing = token.attrGet('class')
  if (existing && (' ' + existing + ' ').indexOf(' ' + cls + ' ') !== -1) return
  token.attrJoin('class', cls)
}

function taskListRule(state) {
  const tokens = state.tokens
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.type !== 'inline') continue
    const children = tok.children
    if (!children || children.length === 0) continue
    let p = i - 1
    if (p >= 0 && tokens[p].type === 'paragraph_open') p--
    if (p < 0 || tokens[p].type !== 'list_item_open') continue
    const first = children[0]
    if (!first || (first.type !== 'text' && first.type !== 'text_special')) continue
    const match = /^\[([ xX])\](?:\s+|$)/.exec(first.content)
    if (!match) continue
    first.content = first.content.slice(match[0].length)
    if (first.content === '') children.shift()
    const checkbox = new state.Token('task_checkbox', 'input', 0)
    checkbox.meta = { checked: match[1] !== ' ' }
    children.unshift(checkbox)
    addTokenClass(tokens[p], 'v2-task-item')
    for (let j = p - 1; j >= 0; j--) {
      const open = tokens[j]
      if ((open.type === 'bullet_list_open' || open.type === 'ordered_list_open') && open.level === tokens[p].level - 1) {
        addTokenClass(open, 'v2-task-list')
        break
      }
    }
  }
}

const MATH_ALT = ['paragraph', 'reference', 'blockquote', 'list']
md.block.ruler.before('fence', 'math_block', mathBlockRule, { alt: MATH_ALT })
md.block.ruler.before('math_block', 'math_bracket_block', mathBracketBlockRule, { alt: MATH_ALT })
md.block.ruler.before('math_block', 'math_dollar_block', mathDollarBlockRule, { alt: MATH_ALT })
md.block.ruler.before('math_block', 'math_env_block', mathEnvBlockRule, { alt: MATH_ALT })
md.inline.ruler.before('text', 'doc_anchor', anchorInlineRule)
md.inline.ruler.before('escape', 'math_delimited_inline', mathDelimitedInlineRule)
md.inline.ruler.after('escape', 'math_inline', mathInlineRule)
md.core.ruler.push('v2_task_list', taskListRule)

// ── Renderer overrides ────────────────────────────────────────────────────────

/** Shared code-fence markup. Raw escaped code only; hydrate.js highlights + adds copy UI. */
function codeBlockHtml(lang, raw) {
  return '<pre class="v2-code" data-v2-lang="' + escapeAttr(lang) + '"><code class="v2-code-raw">' + escapeHtml(raw) + '</code></pre>'
}

md.renderer.rules.fence = function (tokens, idx) {
  const token = tokens[idx]
  return codeBlockHtml(normalizeLang(token.info), stripTrailingNewline(token.content))
}
md.renderer.rules.code_block = function (tokens, idx) {
  return codeBlockHtml('', stripTrailingNewline(tokens[idx].content))
}
md.renderer.rules.math_block = function (tokens, idx) {
  return '<div class="v2-math-block" data-v2-tex="' + escapeAttr(tokens[idx].content) + '"></div>'
}
md.renderer.rules.math_inline = function (tokens, idx) {
  return '<span class="v2-math-inline" data-v2-tex="' + escapeAttr(tokens[idx].content) + '"></span>'
}
md.renderer.rules.math_inline_display = function (tokens, idx) {
  return '<span class="v2-math-inline v2-math-display" data-v2-display="1" data-v2-tex="' + escapeAttr(tokens[idx].content) + '"></span>'
}
md.renderer.rules.task_checkbox = function (tokens, idx) {
  const checked = tokens[idx].meta && tokens[idx].meta.checked
  return '<input class="v2-task-checkbox" type="checkbox" disabled' + (checked ? ' checked' : '') + ' aria-label="' + (checked ? 'Completed task' : 'Incomplete task') + '">'
}
md.renderer.rules.doc_anchor = function (tokens, idx) {
  const meta = tokens[idx].meta
  return anchorSpanHtml(meta && meta.id ? meta.id : '')
}

// Links (including linkified bare URLs) open in a new tab with safe rel.
// Hash-only links stay in this reader and are delegated to its scroll handler.
const defaultLinkOpen = md.renderer.rules.link_open || function (tokens, idx, options, env, self) {
  return self.renderToken(tokens, idx, options)
}
md.renderer.rules.link_open = function (tokens, idx, options, env, self) {
  const token = tokens[idx]
  const anchorId = internalAnchorId(token.attrGet('href') || '')
  if (anchorId !== null) {
    token.attrSet('data-v2-anchor-link', anchorId)
    return defaultLinkOpen(tokens, idx, options, env, self)
  }
  token.attrSet('target', '_blank')
  token.attrSet('rel', 'noreferrer noopener')
  return defaultLinkOpen(tokens, idx, options, env, self)
}

// Images are lazy + async-decoded (large docs should never block first paint).
// When the Reader supplies the source document's path, local destinations are
// rewritten to the host's authenticated file route. Until that metadata arrives
// (or when the transport cannot serve files) a local image renders its alt text
// instead of a broken image icon; remote/data images keep their authored src.
const defaultImage = md.renderer.rules.image
md.renderer.rules.image = function (tokens, idx, options, env, self) {
  const token = tokens[idx]
  if (env && typeof env.resolveImage === 'function') {
    const resolved = env.resolveImage(token.attrGet('src') || '')
    if (resolved && resolved.local) {
      if (resolved.url) {
        token.attrSet('src', resolved.url)
      } else {
        const alt = self.renderInlineAsText(token.children || [], options, env)
        const label = alt || token.attrGet('src') || ''
        return '<span class="v2-image-fallback">' + escapeHtml(label) + '</span>'
      }
    }
  }
  token.attrSet('loading', 'lazy')
  token.attrSet('decoding', 'async')
  return defaultImage(tokens, idx, options, env, self)
}

// ─────────────────────────────────────────────────────────────────────────────
// Plain-text extraction (search + stats) and the block walker
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Extract plain text from an inline token's children.
 *  - math contributes its raw TeX unless skipMath (stats ignore formulas)
 *  - images contribute their alt text unless skipMedia
 *  - soft/hard breaks become spaces when flatten (headings) else newlines
 */
function inlineToText(token, opts) {
  const children = token.children
  if (!children || children.length === 0) return ''
  let out = ''
  for (let i = 0; i < children.length; i++) {
    const c = children[i]
    switch (c.type) {
      case 'text':
      case 'text_special':
      case 'code_inline':
        out += c.content
        break
      case 'math_inline':
      case 'math_inline_display':
        if (!opts.skipMath) out += c.content
        break
      case 'image':
      case 'html_inline':
        if (!opts.skipMedia) out += c.content || ''
        break
      case 'softbreak':
      case 'hardbreak':
        out += opts.flatten ? ' ' : '\n'
        break
      case 'emoji':
        out += c.content || ''
        break
      default:
        break
    }
  }
  return out
}

/**
 * Render a heading's inline tokens for the outline panel: formatting is
 * flattened to escaped text (so outline items stay plain buttons, never nested
 * links), while formulas stay as the same inert placeholders used in the
 * article and are typeset by hydrateMath() when the panel opens.
 */
function inlineToOutlineHtml(token) {
  const children = token && token.children
  if (!children || children.length === 0) return ''
  let out = ''
  for (let i = 0; i < children.length; i++) {
    const c = children[i]
    switch (c.type) {
      case 'text':
      case 'text_special':
      case 'code_inline':
        out += escapeHtml(c.content)
        break
      case 'math_inline':
        out += '<span class="v2-math-inline" data-v2-tex="' + escapeAttr(c.content) + '"></span>'
        break
      case 'math_inline_display':
        out += '<span class="v2-math-inline v2-math-display" data-v2-display="1" data-v2-tex="' + escapeAttr(c.content) + '"></span>'
        break
      case 'image':
      case 'html_inline':
        out += escapeHtml(c.content || '')
        break
      case 'softbreak':
      case 'hardbreak':
        out += ' '
        break
      case 'emoji':
        out += escapeHtml(c.content || '')
        break
      default:
        break
    }
  }
  return out
}

/** Walk a token range and join inline text (plus raw code/TeX unless skipped). */
function collectText(tokens, start, end, opts) {
  let out = ''
  for (let i = start; i <= end; i++) {
    const t = tokens[i]
    if (t.type === 'inline') {
      const piece = inlineToText(t, opts)
      if (piece) out = out ? out + '\n' + piece : piece
    } else if (t.type === 'fence' || t.type === 'code_block') {
      if (!opts.skipCode) {
        const raw = stripTrailingNewline(t.content)
        if (raw) out = out ? out + '\n' + raw : raw
      }
    } else if (t.type === 'math_block') {
      if (!opts.skipMath && t.content) out = out ? out + '\n' + t.content : t.content
    }
  }
  return out
}

function blockTypeOf(firstToken) {
  switch (firstToken.type) {
    case 'heading_open': return 'heading'
    case 'paragraph_open': return 'paragraph'
    case 'fence':
    case 'code_block': return 'code'
    case 'blockquote_open': return 'blockquote'
    case 'bullet_list_open':
    case 'ordered_list_open': return 'list'
    case 'table_open': return 'table'
    case 'math_block': return 'math'
    case 'hr': return 'hr'
    default: return 'other'
  }
}

/**
 * Reading statistics over visible prose (mirrors v1's reading-time semantics):
 * ASCII letter runs count as words (an in-word apostrophe joins), CJK ideographs
 * count one unit each, and code blocks / math formulas are ignored.
 */
function computeStats(visibleText) {
  if (!visibleText) return zeroStats()
  let cjk = 0
  let words = 0
  let state = 0 // 0 outside a word, 1 inside, 2 after an in-word apostrophe
  for (let i = 0; i < visibleText.length; i++) {
    const code = visibleText.charCodeAt(i)
    if (code < 128) {
      if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
        if (state === 0) words++
        state = 1
      } else if (code === 39) {
        state = state === 1 ? 2 : 0
      } else {
        state = 0
      }
    } else if ((code >= 0x3400 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff)) {
      cjk++
      state = 0
    } else if (code === 0x2019) {
      state = state === 1 ? 2 : 0
    } else {
      state = 0
    }
  }
  const units = cjk + words
  if (units === 0) return zeroStats()
  const minutes = Math.max(1, Math.ceil(cjk / 350 + words / 220))
  return { words, cjk, units, minutes }
}

function emptyDocument() {
  return { blocks: [], headings: [], stats: zeroStats() }
}

/** Core parse: may throw on truly unexpected input; parseDocument() guards it. */
function parseUnsafe(source, images) {
  const src = stripFrontmatter(source)
  if (!src || src.trim() === '') return emptyDocument()

  const env = images
    ? {
        resolveImage: destination => resolveImageDestination(images.baseUri, images.documentPath, destination),
      }
    : {}
  const tokens = md.parse(isolateAnchorLines(src), env)
  const blocks = []
  const headings = []
  const visibleChunks = []
  const options = md.options

  let i = 0
  while (i < tokens.length) {
    const first = tokens[i]
    if (first.level !== 0 || first.nesting < 0) { i++; continue }

    let j = i
    if (first.nesting === 1) {
      let depth = 0
      for (; j < tokens.length; j++) {
        depth += tokens[j].nesting
        if (depth <= 0) break
      }
      if (j >= tokens.length) j = tokens.length - 1
    }

    const index = blocks.length
    const anchorOnly = anchorOnlyInline(tokens, i, j)
    const type = anchorOnly ? 'anchor' : blockTypeOf(first)
    let html = ''
    let text = ''
    let level = 0
    let lang = ''

    if (type === 'anchor') {
      html = anchorOnly.children
        .filter(child => child.type === 'doc_anchor')
        .map(child => anchorSpanHtml(child.meta && child.meta.id ? child.meta.id : ''))
        .join('')
    } else if (type === 'heading') {
      level = parseInt(first.tag.slice(1), 10) || 1
      let inlineToken = null
      for (let k = i; k <= j; k++) {
        if (tokens[k].type === 'inline') { inlineToken = tokens[k]; break }
      }
      const headingText = inlineToken
        ? collapseWhitespace(inlineToText(inlineToken, { skipMath: false, skipMedia: false, flatten: true }))
        : ''
      const headingHtml = inlineToken ? inlineToOutlineHtml(inlineToken) : ''
      const headingId = 'v2-h-' + headings.length
      first.attrSet('id', headingId)
      headings.push({ id: headingId, level, text: headingText, html: headingHtml, blockIndex: index })
      text = headingText
      html = md.renderer.render(tokens.slice(i, j + 1), options, env)
      if (inlineToken) {
        const visible = inlineToText(inlineToken, { skipMath: true, skipMedia: true, flatten: true })
        if (visible && visible.trim()) visibleChunks.push(visible)
      }
    } else if (type === 'math') {
      const tex = first.content
      text = tex
      html = '<div class="v2-math-block" data-v2-tex="' + escapeAttr(tex) + '"></div>'
    } else if (type === 'code') {
      lang = normalizeLang(first.info)
      text = stripTrailingNewline(first.content)
      html = codeBlockHtml(lang, text)
    } else {
      html = md.renderer.render(tokens.slice(i, j + 1), options, env)
      text = collectText(tokens, i, j, { skipMath: false, skipMedia: false, skipCode: false, flatten: false }).trim()
      const visible = collectText(tokens, i, j, { skipMath: true, skipMedia: true, skipCode: true, flatten: false }).trim()
      if (visible) visibleChunks.push(visible)
    }

    const block = { id: 'v2-b-' + index, index, type, html, text }
    if (type === 'heading') block.level = level
    if (type === 'code') block.lang = lang
    blocks.push(block)
    i = j + 1
  }

  const stats = computeStats(visibleChunks.join('\n'))
  return { blocks, headings, stats }
}

/** Catastrophic fallback: escaped plain paragraphs, zero markdown features. */
function fallbackParse(source) {
  try {
    const src = stripFrontmatter(source)
    if (!src || src.trim() === '') return emptyDocument()
    const blocks = []
    const chunks = src.split(/\n{2,}/)
    for (let k = 0; k < chunks.length && blocks.length < 4000; k++) {
      const raw = chunks[k].trim()
      if (!raw) continue
      const index = blocks.length
      blocks.push({
        id: 'v2-b-' + index,
        index,
        type: 'paragraph',
        html: '<p>' + escapeHtml(raw).replace(/\n/g, '<br>') + '</p>',
        text: raw.replace(/\s+/g, ' '),
      })
    }
    return { blocks, headings: [], stats: computeStats(src.replace(/\s+/g, ' ')) }
  } catch (_) {
    return emptyDocument()
  }
}

// One-entry cache: repeated parses of the identical text (e.g. a settled
// streaming doc re-rendered) return the previous result without reparsing.
let lastCacheKey = null
let lastResult = null

/**
 * Parse a Markdown document into top-level blocks, outline headings and stats.
 * @param {string} text
 * @param {{ baseUri?: string, documentPath?: string }} [images]
 *   Optional document context for resolving local image destinations. Without
 *   it, authored image sources are left untouched (the pure-parser behaviour).
 * @returns {{ blocks: Array<{id:string,index:number,type:string,html:string,text:string,level?:number,lang?:string}>, headings: Array<{id:string,level:number,text:string,html:string,blockIndex:number}>, stats: {words:number,cjk:number,units:number,minutes:number} }}
 */
export function parseDocument(text, images) {
  const source = typeof text === 'string' ? text : text == null ? '' : String(text)
  const baseUri = images && typeof images.baseUri === 'string' ? images.baseUri : ''
  const documentPath = images && typeof images.documentPath === 'string' ? images.documentPath : ''
  // The same Markdown text in two directories resolves relative images
  // differently, so the cache key includes the image base and document path.
  const cacheKey = (images ? '1' : '0') + '\0' + baseUri + '\0' + documentPath + '\0' + source
  if (cacheKey === lastCacheKey && lastResult !== null) return lastResult
  let result
  try {
    result = parseUnsafe(source, images ? { baseUri, documentPath } : null)
  } catch (error) {
    result = fallbackParse(source)
  }
  lastCacheKey = cacheKey
  lastResult = result
  return result
}

const REGEX_SPECIAL_RE = /[.*+?^${}()|[\]\\]/g

function escapeRegExp(value) {
  return value.replace(REGEX_SPECIAL_RE, '\\$&')
}

/** Short display-ready context around a match (whitespace collapsed, ~120 chars). */
function makeSnippet(text, start, end) {
  const before = 44
  const after = 68
  let from = start - before
  if (from < 0) from = 0
  let to = end + after
  if (to > text.length) to = text.length
  // Do not split a surrogate pair at either edge.
  if (from > 0) {
    const code = text.charCodeAt(from)
    if (code >= 0xdc00 && code <= 0xdfff) from--
  }
  if (to < text.length) {
    const code = text.charCodeAt(to)
    if (code >= 0xdc00 && code <= 0xdfff) to++
  }
  const piece = text.slice(from, to).replace(/\s+/g, ' ').trim()
  return (from > 0 ? '… ' : '') + piece + (to < text.length ? ' …' : '')
}

/**
 * Case-insensitive literal search across the plain text of every block.
 * Non-overlapping, left-to-right, blocks in document order. Works on the raw
 * Markdown-ish plain text (link URLs are not part of block.text).
 *
 * @param {Array} blocks result.blocks from parseDocument
 * @param {string} query
 * @returns {Array<{blockIndex:number,start:number,end:number,text:string,snippet:string}>}
 */
export function findMatches(blocks, query) {
  try {
    if (!Array.isArray(blocks) || typeof query !== 'string') return []
    const needle = query.trim()
    if (!needle) return []
    let pattern
    try {
      pattern = new RegExp(escapeRegExp(needle), 'gi')
    } catch (_) {
      return []
    }
    const found = []
    for (let bi = 0; bi < blocks.length; bi++) {
      const block = blocks[bi]
      if (!block || typeof block.text !== 'string' || block.text === '') continue
      const text = block.text
      pattern.lastIndex = 0
      let match
      while ((match = pattern.exec(text)) !== null) {
        const start = match.index
        const matched = match[0]
        if (matched === '') { pattern.lastIndex++; continue }
        const end = start + matched.length
        found.push({ blockIndex: bi, start, end, text: matched, snippet: makeSnippet(text, start, end) })
      }
    }
    return found
  } catch (_) {
    return []
  }
}

// Internal helpers exported for tests / hydration introspection (not part of the public contract).
export const __internals = { escapeHtml, escapeAttr, stripFrontmatter, normalizeLang, computeStats }
