/**
 * Better Markdown Reading v2 — reading preferences, themes and CSS variables.
 *
 * Pure browser-safe module (no React, no host imports, no side effects on
 * import) so it can be unit-checked from Node as well as bundled for the web.
 *
 * Storage is best-effort: private mode / quota / corrupted JSON must never
 * break the reader — fall back to defaults instead.
 *
 * Palette values are shared with src/client/styles.css ([data-v2-theme]
 * fallbacks for portalled chrome). Keep both in sync.
 */

export const STORAGE_KEY = 'dsh.bmr.v2.settings'

export const FONT_SIZE = Object.freeze({ min: 14, max: 24, step: 1 })
export const LINE_HEIGHT = Object.freeze({ min: 1.5, max: 2.2, step: 0.05 })
export const CONTENT_WIDTH = Object.freeze({ min: 600, max: 980, step: 20 })

export const FONTS = Object.freeze([
  { id: 'sans', label: '无衬线', labelEn: 'Sans' },
  { id: 'serif', label: '衬线', labelEn: 'Serif' },
])

export const FONT_STACKS = Object.freeze({
  sans: '"Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", "Helvetica Neue", Arial, sans-serif',
  serif: 'Georgia, "Iowan Old Style", "Palatino Linotype", "Book Antiqua", "Songti SC", "STSong", "Noto Serif SC", "Noto Serif CJK SC", "SimSun", "Times New Roman", serif',
})

export const HEADING_FONT = '"Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, Georgia, "Songti SC", "STSong", "Noto Serif SC", "Noto Serif CJK SC", "SimSun", "Times New Roman", serif'
export const CODE_FONT = 'ui-monospace, "Cascadia Code", "Cascadia Mono", "SF Mono", "JetBrains Mono", Menlo, Consolas, "Liberation Mono", "Courier New", monospace'

/**
 * Reading palettes. "shadow" is a colour (rgba) used inside box-shadow
 * declarations; the remaining tokens map 1:1 onto --v2-* CSS variables.
 */
export const THEMES = Object.freeze([
  Object.freeze({
    id: 'paper', name: '纸感', nameEn: 'Paper', tone: 'light',
    bg: '#faf7f1', panelBg: '#fffdf9', fg: '#27221c', muted: '#6b6257',
    border: '#e7e0d4', borderStrong: '#d3c9b8',
    accent: '#a5481f', accentSoft: '#f4e6d8', accentContrast: '#fffaf4',
    link: '#96411c',
    codeBg: '#f2ede4', codeFg: '#322c24', inlineCodeBg: '#f0ebe0',
    hover: '#f1ebe0', selection: '#e8d8c2', quoteBg: '#f5efe4',
    shadow: 'rgba(60, 44, 26, 0.30)',
    codeBanner: '#eae3d6', focus: 'rgba(165, 72, 31, 0.38)', flash: 'rgba(214, 158, 70, 0.24)',
    mark: 'rgba(226, 170, 78, 0.42)', danger: '#b3392b', ok: '#3f7d4e',
  }),
  Object.freeze({
    id: 'sepia', name: '暖褐', nameEn: 'Sepia', tone: 'light',
    bg: '#f3e9d5', panelBg: '#fbf5e8', fg: '#382c1e', muted: '#6f5d46',
    border: '#e2d2b7', borderStrong: '#cdb893',
    accent: '#96461d', accentSoft: '#ecdbc0', accentContrast: '#fff9ef',
    link: '#86401a',
    codeBg: '#ebdec5', codeFg: '#3a2e21', inlineCodeBg: '#e9dcc2',
    hover: '#eaddc5', selection: '#dfc9a4', quoteBg: '#efe2cb',
    shadow: 'rgba(70, 46, 18, 0.30)',
    codeBanner: '#e2d2b4', focus: 'rgba(150, 70, 29, 0.40)', flash: 'rgba(190, 124, 44, 0.24)',
    mark: 'rgba(213, 150, 62, 0.45)', danger: '#a13a25', ok: '#4b7a3f',
  }),
  Object.freeze({
    id: 'light', name: '素白', nameEn: 'Light', tone: 'light',
    bg: '#ffffff', panelBg: '#ffffff', fg: '#1c222b', muted: '#5c6775',
    border: '#e6e9ee', borderStrong: '#cdd4de',
    accent: '#2c5ea8', accentSoft: '#e8f0fb', accentContrast: '#ffffff',
    link: '#2a579a',
    codeBg: '#f4f6f9', codeFg: '#20262e', inlineCodeBg: '#f0f3f7',
    hover: '#f0f3f7', selection: '#d2e1f5', quoteBg: '#f4f7fb',
    shadow: 'rgba(22, 34, 54, 0.24)',
    codeBanner: '#e9edf2', focus: 'rgba(44, 94, 168, 0.36)', flash: 'rgba(90, 145, 255, 0.20)',
    mark: 'rgba(255, 209, 102, 0.55)', danger: '#c0392b', ok: '#2f7d4f',
  }),
  Object.freeze({
    id: 'dark', name: '墨夜', nameEn: 'Dark', tone: 'dark',
    bg: '#1b1916', panelBg: '#24211d', fg: '#ece5d8', muted: '#a99f8e',
    border: '#35302a', borderStrong: '#4c453b',
    accent: '#e59a64', accentSoft: '#3c2d21', accentContrast: '#1b140f',
    link: '#f0ac7c',
    codeBg: '#141210', codeFg: '#e8e1d4', inlineCodeBg: '#2b2722',
    hover: '#2c2823', selection: '#584636', quoteBg: '#24211c',
    shadow: 'rgba(0, 0, 0, 0.60)',
    codeBanner: '#211e1a', focus: 'rgba(229, 154, 100, 0.45)', flash: 'rgba(229, 154, 100, 0.18)',
    mark: 'rgba(229, 154, 100, 0.32)', danger: '#f2938a', ok: '#8fce9f',
  }),
])

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'paper',
  fontSize: 17,
  lineHeight: 1.8,
  contentWidth: 760,
  font: 'sans',
})

const THEME_IDS = new Set(THEMES.map(theme => theme.id))
const FONT_IDS = new Set(FONTS.map(font => font.id))

function clampNumber(value, min, max, fallback) {
  const number = typeof value === 'string' && value.trim() === '' ? NaN : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

/** Coerce arbitrary persisted/partial input into a complete, valid settings object. */
export function normalizeSettings(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const theme = THEME_IDS.has(input.theme) ? input.theme : DEFAULT_SETTINGS.theme
  const font = FONT_IDS.has(input.font) ? input.font : DEFAULT_SETTINGS.font
  const fontSize = Math.round(clampNumber(input.fontSize, FONT_SIZE.min, FONT_SIZE.max, DEFAULT_SETTINGS.fontSize))
  const lineHeight = Math.round(clampNumber(input.lineHeight, LINE_HEIGHT.min, LINE_HEIGHT.max, DEFAULT_SETTINGS.lineHeight) * 100) / 100
  const widthRaw = clampNumber(input.contentWidth, CONTENT_WIDTH.min, CONTENT_WIDTH.max, DEFAULT_SETTINGS.contentWidth)
  const contentWidth = Math.round(widthRaw / CONTENT_WIDTH.step) * CONTENT_WIDTH.step
  return { theme, fontSize, lineHeight, contentWidth, font }
}

/** Read settings from localStorage; never throws, always returns a complete object. */
export function loadSettings() {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return { ...DEFAULT_SETTINGS }
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    return normalizeSettings(JSON.parse(raw))
  } catch (error) {
    return { ...DEFAULT_SETTINGS }
  }
}

/** Persist settings to localStorage. Returns true on success, false when storage is unavailable. */
export function saveSettings(settings) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return false
    const next = normalizeSettings(settings)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    return true
  } catch (error) {
    return false
  }
}

/** Resolve a theme id to its palette object (falls back to the default theme). */
export function getTheme(id) {
  return THEMES.find(theme => theme.id === id) || THEMES[0]
}

/** Next theme in the quick-toggle cycle (paper → sepia → light → dark → paper). */
export function nextTheme(id) {
  const index = THEMES.findIndex(theme => theme.id === id)
  return THEMES[(index + 1) % THEMES.length].id
}

/** Display name for a theme in the active UI language. */
export function themeLabel(id, lang) {
  const theme = getTheme(id)
  return lang === 'zh' ? theme.name : theme.nameEn
}

/**
 * Build the CSS custom properties applied inline on .v2-reader (and mirrored
 * onto <html> while mounted so portalled chrome inherits the exact values).
 * Formats: sizes are "<n>px", line-height is unitless, fonts are full stacks,
 * shadow is an rgba colour.
 * @param {object} settings
 * @returns {Record<string, string>}
 */
export function buildCssVars(settings) {
  const s = normalizeSettings(settings)
  const theme = getTheme(s.theme)
  return {
    '--v2-bg': theme.bg,
    '--v2-fg': theme.fg,
    '--v2-muted': theme.muted,
    '--v2-border': theme.border,
    '--v2-border-strong': theme.borderStrong,
    '--v2-accent': theme.accent,
    '--v2-accent-fg': theme.accentContrast,
    '--v2-accent-contrast': theme.accentContrast,
    '--v2-accent-soft': theme.accentSoft,
    '--v2-link': theme.link,
    '--v2-code-bg': theme.codeBg,
    '--v2-code-fg': theme.codeFg,
    '--v2-code-banner': theme.codeBanner,
    '--v2-inline-code-bg': theme.inlineCodeBg,
    '--v2-panel-bg': theme.panelBg,
    '--v2-hover': theme.hover,
    '--v2-selection': theme.selection,
    '--v2-quote-bg': theme.quoteBg,
    '--v2-shadow': theme.shadow,
    '--v2-focus': theme.focus,
    '--v2-flash': theme.flash,
    '--v2-mark': theme.mark,
    '--v2-danger': theme.danger,
    '--v2-ok': theme.ok,
    '--v2-font': FONT_STACKS[s.font] || FONT_STACKS.sans,
    '--v2-font-heading': HEADING_FONT,
    '--v2-code-font': CODE_FONT,
    '--v2-font-size': s.fontSize + 'px',
    '--v2-line-height': String(s.lineHeight),
    '--v2-content-width': s.contentWidth + 'px',
  }
}
