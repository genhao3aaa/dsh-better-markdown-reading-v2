/**
 * Better Markdown Reading v2 — vendor CSS for hydrated code blocks.
 *
 * Syntax colors are authored against the reader's theme tokens so they stay
 * readable on paper/sepia/light/dark backgrounds without shipping a separate
 * highlight.js theme per theme. Every color is `var(--v2-syn-*, fallback)`;
 * the fallback mixes a hue with --v2-code-fg (dark on light themes, light on
 * dark themes), and css-dev can override any --v2-syn-* token per theme.
 *
 * ensureVendorCss() injects this once into document.head. hydrateBlock() calls
 * it lazily, so syntax colors exist even if Reader never imports SYNTAX_CSS.
 */

const TOKENS = {
  comment: 'color-mix(in srgb, #7d8590 74%, var(--v2-code-fg, #24292f))',
  keyword: 'color-mix(in srgb, #9a3f8f 78%, var(--v2-code-fg, #24292f))',
  string: 'color-mix(in srgb, #2e7d4f 78%, var(--v2-code-fg, #24292f))',
  number: 'color-mix(in srgb, #b45309 80%, var(--v2-code-fg, #24292f))',
  title: 'color-mix(in srgb, #2f5fb3 80%, var(--v2-code-fg, #24292f))',
  type: 'color-mix(in srgb, #0e7490 80%, var(--v2-code-fg, #24292f))',
  builtin: 'color-mix(in srgb, #7c3aed 78%, var(--v2-code-fg, #24292f))',
  attr: 'color-mix(in srgb, #9a5b13 80%, var(--v2-code-fg, #24292f))',
  meta: 'color-mix(in srgb, #6d28d9 78%, var(--v2-code-fg, #24292f))',
  variable: 'color-mix(in srgb, #4b5563 70%, var(--v2-code-fg, #24292f))',
  tag: 'color-mix(in srgb, #b3413f 80%, var(--v2-code-fg, #24292f))',
  addition: 'color-mix(in srgb, #2f7d4f 80%, var(--v2-code-fg, #24292f))',
  deletion: 'color-mix(in srgb, #b3413f 80%, var(--v2-code-fg, #24292f))',
  punctuation: 'color-mix(in srgb, #6b7280 62%, var(--v2-code-fg, #24292f))',
  operator: 'color-mix(in srgb, #6b7280 70%, var(--v2-code-fg, #24292f))',
}

function token(name) {
  return 'var(--v2-syn-' + name + ', ' + TOKENS[name] + ')'
}

const RULES = [
  '/* Better Markdown Reading v2 — syntax tokens (fallback for css-dev --v2-syn-* vars). */',
  '.v2-code-raw.hljs { background: transparent; color: inherit; }',
  '.hljs-comment, .hljs-quote { color: ' + token('comment') + '; font-style: italic; }',
  '.hljs-keyword, .hljs-doctag, .hljs-template-tag, .hljs-selector-tag, .hljs-function { color: ' + token('keyword') + '; }',
  '.hljs-string, .hljs-regexp, .hljs-char.escape_, .hljs-template-variable { color: ' + token('string') + '; }',
  '.hljs-number, .hljs-literal, .hljs-symbol, .hljs-bullet { color: ' + token('number') + '; }',
  '.hljs-title, .hljs-section { color: ' + token('title') + '; }',
  '.hljs-title.class_, .hljs-type { color: ' + token('type') + '; }',
  '.hljs-built_in { color: ' + token('builtin') + '; }',
  '.hljs-attr, .hljs-attribute, .hljs-property, .hljs-selector-attr, .hljs-selector-class, .hljs-selector-id, .hljs-selector-pseudo { color: ' + token('attr') + '; }',
  '.hljs-meta, .hljs-meta .hljs-keyword { color: ' + token('meta') + '; }',
  '.hljs-variable, .hljs-variable.language_, .hljs-template-variable { color: ' + token('variable') + '; }',
  '.hljs-tag, .hljs-name, .hljs-tag .hljs-attr { color: ' + token('tag') + '; }',
  '.hljs-punctuation { color: ' + token('punctuation') + '; }',
  '.hljs-operator { color: ' + token('operator') + '; }',
  '.hljs-params { color: inherit; }',
  '.hljs-addition { color: ' + token('addition') + '; background: color-mix(in srgb, ' + token('addition') + ' 13%, transparent); }',
  '.hljs-deletion { color: ' + token('deletion') + '; background: color-mix(in srgb, ' + token('deletion') + ' 13%, transparent); }',
  '.hljs-emphasis { font-style: italic; }',
  '.hljs-strong { font-weight: 650; }',
  '.hljs-link { text-decoration: underline; text-underline-offset: 2px; }',
  '.hljs-code, .hljs-formula, .hljs-subst { color: inherit; }',
]

/** Syntax-token stylesheet text (also exported so Reader/CSS can inspect or inline it). */
export const SYNTAX_CSS = RULES.join('\n') + '\n'

const STYLE_ID = 'v2-vendor-css'

/**
 * Idempotently ensure the syntax stylesheet exists in the current document.
 * Safe in non-DOM environments (SSR/tests): simply returns false there.
 */
export function ensureVendorCss() {
  try {
    if (typeof document === 'undefined' || !document.head) return false
    if (document.getElementById(STYLE_ID)) return true
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.setAttribute('data-v2-vendor', 'syntax')
    style.textContent = SYNTAX_CSS
    document.head.appendChild(style)
    return true
  } catch (_) {
    return false
  }
}

export default SYNTAX_CSS
