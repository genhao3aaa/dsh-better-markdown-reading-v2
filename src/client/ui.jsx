/**
 * Better Markdown Reading v2 — floating chrome (dock, panels, toast).
 *
 * Everything here is rendered through portals directly under document.body as
 * position:fixed siblings of the host app, so the reading surface never
 * reserves layout space for chrome. Each portal root receives its own
 * reader's --v2-* tokens and --v2-pane-* box via `chromeStyle`, so split or
 * floating readers stay independent; `data-v2-theme` remains the CSS fallback.
 */
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CONTENT_WIDTH, FONT_SIZE, FONTS, LINE_HEIGHT, THEMES, getTheme } from './settings.js'
import { hydrateMath } from './hydrate.js'
import {
  IconArrowDown, IconArrowUp, IconCheck, IconClose, IconMoon, IconOutline, IconQuote, IconReset,
  IconSearch, IconSliders, IconSun,
} from './icons.jsx'

// Show at most 60 hits; the header count still reflects every match (README documents 60).
const SEARCH_HIT_LIMIT = 60

function cx(...names) {
  return names.filter(Boolean).join(' ')
}

function isZh(t) {
  return Boolean(t && t.lang === 'zh')
}

function label(t, key, fallback) {
  const value = typeof t === 'function' ? t(key) : ''
  return value && value !== key ? value : fallback
}

function portal(node) {
  if (typeof document === 'undefined' || !document.body) return null
  return createPortal(node, document.body)
}

/** Keep focus in the search box when a pointer clicks a result or arrow. */
function keepInputFocus(event) {
  event.preventDefault()
}

function highlightSnippet(text, query) {
  const needle = query.trim()
  if (!needle || !text) return text
  const haystack = text.toLowerCase()
  const lower = needle.toLowerCase()
  const out = []
  let cursor = 0
  let key = 0
  while (cursor < text.length) {
    const at = haystack.indexOf(lower, cursor)
    if (at < 0) {
      out.push(text.slice(cursor))
      break
    }
    if (at > cursor) out.push(text.slice(cursor, at))
    out.push(<mark key={'m' + key++}>{text.slice(at, at + needle.length)}</mark>)
    cursor = at + needle.length
  }
  return out
}

function snippetFor(match, blocks, query) {
  const block = blocks && blocks[match.blockIndex] && blocks[match.blockIndex].index === match.blockIndex
    ? blocks[match.blockIndex]
    : (Array.isArray(blocks) ? blocks.find(item => item && item.index === match.blockIndex) : null)
  let text = ''
  if (typeof match.snippet === 'string' && match.snippet.trim()) {
    text = match.snippet
  } else {
    const raw = block && typeof block.text === 'string' ? block.text : ''
    if (raw) {
      const start = Math.max(0, (Number(match.start) || 0) - 40)
      const end = Math.min(raw.length, (Number(match.end) || start) + 56)
      text = (start > 0 ? '…' : '') + raw.slice(start, end) + (end < raw.length ? '…' : '')
    } else if (typeof match.text === 'string') {
      text = match.text
    }
  }
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length > 160) text = text.slice(0, 158).trimEnd() + '…'
  return text || query.trim()
}

/* ─────────────────────────── Top toolbar ─────────────────────────── */
/* Historically a bottom-centre floating dock; v2.0.2 promotes it to a fixed
   top toolbar anchored to the reading pane (same .v2-dock / .v2-dock-btn
   hooks, so readers, tests and benchmarks keep working). */

export function FloatingDock({
  onOutline, onSearch, onSettings, onTheme, onFontDown, onFontUp,
  fontSize = 17, paneWidth = 0, title = '', theme, t, panel = null, instanceId = null, chromeStyle = null,
}) {
  const themeObj = getTheme(theme)
  const themeName = isZh(t) ? themeObj.name : themeObj.nameEn
  const themeTitle = typeof t === 'function' ? t('theme.toggle', { name: themeName }) : 'Theme: ' + themeName
  const outlineOpen = panel === 'outline'
  const searchOpen = panel === 'search'
  const settingsOpen = panel === 'settings'
  const compact = paneWidth > 0 && paneWidth < 600
  const narrow = paneWidth > 0 && paneWidth < 430
  const toolbarClass = cx('v2-dock', 'v2-toolbar', compact && 'is-compact', narrow && 'is-narrow')
  return portal(
    <header
      className={toolbarClass}
      aria-label={label(t, 'toolbar.label', 'Reader toolbar')}
      data-v2-dock=""
      data-v2-toolbar=""
      data-v2-instance={instanceId}
      data-v2-theme={theme}
      style={chromeStyle}
    >
      <div className="v2-toolbar-lead">
        <span className="v2-toolbar-mark" aria-hidden="true" />
        <span className="v2-toolbar-title" title={title || undefined}>{title || label(t, 'dock.label', 'Reading tools')}</span>
      </div>
      <nav className="v2-toolbar-actions" aria-label={label(t, 'dock.label', 'Reading tools')}>
        <button
          type="button"
          className={cx('v2-dock-btn', outlineOpen && 'is-active')}
          data-v2-action="outline"
          aria-label={label(t, 'outline.open', 'Outline')}
          title={label(t, 'outline.open', 'Outline')}
          aria-haspopup="dialog"
          aria-expanded={outlineOpen}
          onClick={onOutline}
        >
          <IconOutline size={16} />
          <span className="v2-toolbar-label">{label(t, 'outline.open', 'Outline')}</span>
        </button>
        <button
          type="button"
          className={cx('v2-dock-btn', searchOpen && 'is-active')}
          data-v2-action="search"
          aria-label={label(t, 'search.open', 'Search document')}
          title={label(t, 'search.openTitle', 'Search document (Ctrl/⌘ F)')}
          aria-haspopup="dialog"
          aria-expanded={searchOpen}
          onClick={onSearch}
        >
          <IconSearch size={16} />
          <span className="v2-toolbar-label">{label(t, 'search.label', 'Search')}</span>
        </button>
        <span className="v2-dock-sep" aria-hidden="true" />
        <button
          type="button"
          className="v2-dock-btn"
          data-v2-action="theme"
          data-v2-theme-current={themeObj.id}
          aria-label={themeTitle}
          title={themeTitle}
          onClick={onTheme}
        >
          {themeObj.tone === 'dark' ? <IconMoon size={16} /> : <IconSun size={16} />}
          <span className="v2-toolbar-label">{label(t, 'theme.label', 'Theme')}</span>
        </button>
        <button
          type="button"
          className={cx('v2-dock-btn', settingsOpen && 'is-active')}
          data-v2-action="settings"
          aria-label={label(t, 'settings.open', 'Reading settings')}
          title={label(t, 'settings.open', 'Reading settings')}
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          onClick={onSettings}
        >
          <IconSliders size={16} />
          <span className="v2-toolbar-label">{label(t, 'settings.label', 'Settings')}</span>
        </button>
        <span className="v2-dock-sep v2-toolbar-sep-font" aria-hidden="true" />
        <div className="v2-toolbar-font" role="group" aria-label={label(t, 'settings.fontSize', 'Font size')}>
          <button
            type="button"
            className="v2-toolbar-step"
            data-v2-font-step="down"
            aria-label={label(t, 'font.down', 'Decrease font size')}
            title={label(t, 'font.down', 'Decrease font size')}
            onClick={onFontDown}
          >
            A−
          </button>
          <span className="v2-toolbar-fontvalue" aria-hidden="true">{fontSize}</span>
          <button
            type="button"
            className="v2-toolbar-step"
            data-v2-font-step="up"
            aria-label={label(t, 'font.up', 'Increase font size')}
            title={label(t, 'font.up', 'Increase font size')}
            onClick={onFontUp}
          >
            A+
          </button>
        </div>
      </nav>
    </header>,
  )
}

/* ───────────────────────────── Outline ───────────────────────────── */

export function OutlinePanel({ headings, activeId, onSelect, onClose, t, theme, instanceId = null, chromeStyle = null }) {
  const listRef = useRef(null)
  const panelRef = useRef(null)
  const items = Array.isArray(headings) ? headings : []

  useEffect(() => {
    const panel = panelRef.current
    if (panel && typeof panel.focus === 'function') {
      try { panel.focus({ preventScroll: true }) } catch (error) { /* ignore */ }
    }
  }, [])

  useEffect(() => {
    const list = listRef.current
    if (!list || !activeId) return
    const active = list.querySelector('.v2-outline-item.is-active')
    if (!active) return
    const listRect = list.getBoundingClientRect()
    const itemRect = active.getBoundingClientRect()
    if (itemRect.top < listRect.top + 10) list.scrollTop -= (listRect.top + 10 - itemRect.top)
    else if (itemRect.bottom > listRect.bottom - 10) list.scrollTop += (itemRect.bottom - listRect.bottom + 10)
  }, [activeId, items.length])

  // Outline items are a body portal (outside .v2-reader), so the article
  // observer never reaches their formula placeholders. Typeset them whenever
  // the panel opens or the parsed headings change; calls are idempotent.
  useEffect(() => {
    hydrateMath(listRef.current)
  }, [items])

  return portal(
    <aside
      ref={panelRef}
      className="v2-panel v2-panel-outline"
      role="dialog"
      aria-label={label(t, 'outline.aria', 'Document outline')}
      data-v2-panel="outline"
      data-v2-instance={instanceId}
      data-v2-theme={theme}
      style={chromeStyle}
      tabIndex={-1}
    >
      <div className="v2-panel-head">
        <h2 className="v2-panel-title">
          {label(t, 'outline.title', 'Outline')}
          {items.length > 0 ? <span className="v2-chip">{items.length}</span> : null}
        </h2>
        <button
          type="button"
          className="v2-panel-close v2-icon-btn"
          aria-label={label(t, 'close', 'Close')}
          title={label(t, 'close', 'Close')}
          onClick={onClose}
        >
          <IconClose size={16} />
        </button>
      </div>
      <nav ref={listRef} className="v2-panel-body v2-outline-list" aria-label={label(t, 'outline.aria', 'Document outline')}>
        {items.length === 0 ? (
          <p className="v2-outline-empty">{label(t, 'outline.empty', 'No headings in this document')}</p>
        ) : items.map(heading => {
          const level = Math.max(1, Math.min(6, Number(heading.level) || 1))
          const active = heading.id === activeId
          return (
            <button
              key={heading.id || heading.blockIndex}
              type="button"
              className={cx('v2-outline-item', 'v2-outline-level-' + level, active && 'is-active')}
              data-v2-heading-id={heading.id}
              data-v2-outline-level={level}
              aria-current={active ? 'location' : undefined}
              title={heading.text || undefined}
              onClick={() => onSelect(heading)}
            >
              {heading.html ? (
                <span className="v2-outline-label" dangerouslySetInnerHTML={{ __html: heading.html }} />
              ) : (heading.text || heading.id)}
            </button>
          )
        })}
      </nav>
    </aside>,
  )
}

/* ───────────────────────────── Search ───────────────────────────── */

export function SearchPanel({
  query, onQuery, matches, index, onNext, onPrev, onSelect, onClose, t, theme, blocks, focusSignal = 0, maxHits = SEARCH_HIT_LIMIT, instanceId = null, chromeStyle = null,
}) {
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const results = Array.isArray(matches) ? matches : []
  const total = results.length
  const trimmed = typeof query === 'string' ? query.trim() : ''
  const safeIndex = total > 0 ? Math.min(Math.max(Number(index) || 0, 0), total - 1) : 0
  const shown = results.slice(0, maxHits)

  useEffect(() => {
    const input = inputRef.current
    if (!input || typeof input.focus !== 'function') return
    try {
      input.focus({ preventScroll: true })
      if (typeof input.select === 'function') input.select()
    } catch (error) { /* ignore */ }
  }, [focusSignal])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const active = list.querySelector('.v2-search-hit.is-active')
    if (!active) return
    const listRect = list.getBoundingClientRect()
    const itemRect = active.getBoundingClientRect()
    if (itemRect.top < listRect.top + 8) list.scrollTop -= (listRect.top + 8 - itemRect.top)
    else if (itemRect.bottom > listRect.bottom - 8) list.scrollTop += (itemRect.bottom - listRect.bottom + 8)
  }, [safeIndex, query, results])

  const countText = !trimmed
    ? label(t, 'search.hint', 'Type to search')
    : total > 0
      ? (safeIndex + 1) + ' / ' + total
      : '0 / 0'

  const handleKeyDown = event => {
    if (event.isComposing || event.nativeEvent?.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (total === 0) return
      if (event.shiftKey) { if (typeof onPrev === 'function') onPrev() }
      else if (typeof onNext === 'function') onNext()
    }
  }

  const handleClear = () => {
    if (typeof onQuery === 'function') onQuery('')
    const input = inputRef.current
    if (input && typeof input.focus === 'function') {
      try { input.focus({ preventScroll: true }) } catch (error) { /* ignore */ }
    }
  }

  return portal(
    <aside
      className="v2-panel v2-panel-search"
      role="dialog"
      aria-label={label(t, 'search.title', 'Search')}
      data-v2-panel="search"
      data-v2-instance={instanceId}
      data-v2-theme={theme}
      style={chromeStyle}
    >
      <div className="v2-panel-head">
        <h2 className="v2-panel-title">{label(t, 'search.title', 'Search')}</h2>
        <button
          type="button"
          className="v2-panel-close v2-icon-btn"
          aria-label={label(t, 'close', 'Close')}
          title={label(t, 'close', 'Close')}
          onClick={onClose}
        >
          <IconClose size={16} />
        </button>
      </div>
      <div className="v2-search-field v2-search-bar">
        <span className="v2-search-icon" aria-hidden="true"><IconSearch size={16} /></span>
        <input
          ref={inputRef}
          className="v2-search-input"
          data-v2-search-input=""
          type="search"
          value={typeof query === 'string' ? query : ''}
          onChange={event => { if (typeof onQuery === 'function') onQuery(event.target.value) }}
          onKeyDown={handleKeyDown}
          placeholder={label(t, 'search.placeholder', 'Search this document…')}
          aria-label={label(t, 'search.input', 'Search document content')}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
        />
        {query ? (
          <button
            type="button"
            className="v2-search-clear v2-icon-btn"
            aria-label={label(t, 'search.clear', 'Clear search')}
            title={label(t, 'search.clear', 'Clear search')}
            onClick={handleClear}
          >
            <IconClose size={14} />
          </button>
        ) : null}
      </div>
      <div className="v2-search-actions">
        <span className="v2-search-count" data-v2-search-count="" aria-live="polite">{countText}</span>
        <div className="v2-search-nav">
          <button
            type="button"
            className="v2-btn v2-btn-icon"
            data-v2-search-prev=""
            aria-label={label(t, 'search.prev', 'Previous match')}
            title={label(t, 'search.prev', 'Previous match')}
            disabled={total === 0}
            onMouseDown={keepInputFocus}
            onClick={() => { if (typeof onPrev === 'function' && total > 0) onPrev() }}
          >
            <IconArrowUp size={16} />
          </button>
          <button
            type="button"
            className="v2-btn v2-btn-icon"
            data-v2-search-next=""
            aria-label={label(t, 'search.next', 'Next match')}
            title={label(t, 'search.next', 'Next match')}
            disabled={total === 0}
            onMouseDown={keepInputFocus}
            onClick={() => { if (typeof onNext === 'function' && total > 0) onNext() }}
          >
            <IconArrowDown size={16} />
          </button>
        </div>
      </div>
      <div ref={listRef} className="v2-panel-body v2-search-results" aria-label={label(t, 'search.results', 'Search results')}>
        {total === 0 ? (
          trimmed ? (
            <p className="v2-search-empty">{label(t, 'search.none', 'No matches found')}</p>
          ) : (
            <p className="v2-search-empty v2-search-idle">{label(t, 'search.idle', 'Type a keyword, then press Enter to jump to the next match')}</p>
          )
        ) : shown.map((match, i) => {
          const snippet = snippetFor(match, blocks, query)
          return (
            <button
              key={(match.blockIndex ?? 0) + ':' + (match.start ?? i)}
              type="button"
              className={cx('v2-search-hit', 'v2-match', i === safeIndex && 'is-active')}
              data-v2-search-hit-index={i}
              data-v2-search-block={match.blockIndex}
              aria-current={i === safeIndex ? 'true' : undefined}
              title={snippet}
              onMouseDown={keepInputFocus}
              onClick={() => { if (typeof onSelect === 'function') onSelect(match, i) }}
            >
              <span className="v2-search-hit-index" aria-hidden="true">{i + 1}</span>
              <span className="v2-search-hit-text">{highlightSnippet(snippet, query)}</span>
            </button>
          )
        })}
        {total > maxHits ? (
          <div className="v2-search-more">
            {label(t, 'search.more', 'Showing first {shown} of {total} matches').replace('{shown}', String(maxHits)).replace('{total}', String(total))}
          </div>
        ) : null}
      </div>
    </aside>,
  )
}

/* ───────────────────────────── Settings ───────────────────────────── */

export function SettingsPanel({ settings, onChange, onReset, onClose, t, theme, instanceId = null, chromeStyle = null }) {
  const panelRef = useRef(null)
  const uid = useId()
  const base = 'v2-set-' + String(uid).replace(/[^a-zA-Z0-9_-]/g, '')
  const s = settings || {}
  const zh = isZh(t)
  const emit = patch => { if (typeof onChange === 'function') onChange(patch) }

  useEffect(() => {
    const panel = panelRef.current
    if (panel && typeof panel.focus === 'function') {
      try { panel.focus({ preventScroll: true }) } catch (error) { /* ignore */ }
    }
  }, [])

  return portal(
    <aside
      ref={panelRef}
      className="v2-panel v2-panel-settings"
      role="dialog"
      aria-label={label(t, 'settings.title', 'Reading settings')}
      data-v2-panel="settings"
      data-v2-instance={instanceId}
      data-v2-theme={theme}
      style={chromeStyle}
      tabIndex={-1}
    >
      <div className="v2-panel-head">
        <h2 className="v2-panel-title">{label(t, 'settings.title', 'Reading settings')}</h2>
        <button
          type="button"
          className="v2-panel-close v2-icon-btn"
          aria-label={label(t, 'close', 'Close')}
          title={label(t, 'close', 'Close')}
          onClick={onClose}
        >
          <IconClose size={16} />
        </button>
      </div>
      <div className="v2-panel-body v2-settings-body">
        <section className="v2-settings-section">
          <div className="v2-settings-row">
            <span className="v2-settings-label" id={base + '-theme'}>{label(t, 'settings.theme', 'Theme')}</span>
          </div>
          <div className="v2-theme-grid" role="group" aria-labelledby={base + '-theme'}>
            {THEMES.map(item => {
              const active = item.id === s.theme
              const name = zh ? item.name : item.nameEn
              return (
                <button
                  key={item.id}
                  type="button"
                  className={cx('v2-theme-card', active && 'is-active')}
                  data-v2-theme-option={item.id}
                  aria-pressed={active}
                  aria-label={name}
                  title={name}
                  onClick={() => emit({ theme: item.id })}
                >
                  <span
                    className="v2-theme-swatch"
                    style={{ background: item.bg, color: item.fg, borderColor: item.border }}
                    aria-hidden="true"
                  >
                    <span className="v2-theme-swatch-aa">Aa</span>
                    <span className="v2-theme-swatch-dot" style={{ background: item.accent }} />
                  </span>
                  <span className="v2-theme-name">{name}</span>
                </button>
              )
            })}
          </div>
        </section>

        <section className="v2-settings-section">
          <div className="v2-settings-row">
            <label className="v2-settings-label" htmlFor={base + '-fontsize'}>{label(t, 'settings.fontSize', 'Font size')}</label>
            <span className="v2-settings-value" data-v2-value="fontSize">{s.fontSize}px</span>
          </div>
          <input
            id={base + '-fontsize'}
            className="v2-range"
            data-v2-setting="fontSize"
            type="range"
            min={FONT_SIZE.min}
            max={FONT_SIZE.max}
            step={FONT_SIZE.step}
            value={Number.isFinite(Number(s.fontSize)) ? Number(s.fontSize) : 17}
            onChange={event => emit({ fontSize: Number(event.target.value) })}
          />
        </section>

        <section className="v2-settings-section">
          <div className="v2-settings-row">
            <label className="v2-settings-label" htmlFor={base + '-lineheight'}>{label(t, 'settings.lineHeight', 'Line height')}</label>
            <span className="v2-settings-value" data-v2-value="lineHeight">{Number(s.lineHeight ?? 1.8).toFixed(2)}</span>
          </div>
          <input
            id={base + '-lineheight'}
            className="v2-range"
            data-v2-setting="lineHeight"
            type="range"
            min={LINE_HEIGHT.min}
            max={LINE_HEIGHT.max}
            step={LINE_HEIGHT.step}
            value={Number.isFinite(Number(s.lineHeight)) ? Number(s.lineHeight) : 1.8}
            onChange={event => emit({ lineHeight: Math.round(Number(event.target.value) * 100) / 100 })}
          />
        </section>

        <section className="v2-settings-section">
          <div className="v2-settings-row">
            <label className="v2-settings-label" htmlFor={base + '-width'}>{label(t, 'settings.width', 'Content width')}</label>
            <span className="v2-settings-value" data-v2-value="contentWidth">{s.contentWidth}px</span>
          </div>
          <input
            id={base + '-width'}
            className="v2-range"
            data-v2-setting="contentWidth"
            type="range"
            min={CONTENT_WIDTH.min}
            max={CONTENT_WIDTH.max}
            step={CONTENT_WIDTH.step}
            value={Number.isFinite(Number(s.contentWidth)) ? Number(s.contentWidth) : 760}
            onChange={event => emit({ contentWidth: Number(event.target.value) })}
          />
        </section>

        <section className="v2-settings-section">
          <div className="v2-settings-row">
            <span className="v2-settings-label" id={base + '-font'}>{label(t, 'settings.font', 'Body font')}</span>
          </div>
          <div className="v2-seg" role="group" aria-labelledby={base + '-font'}>
            {FONTS.map(font => {
              const active = font.id === s.font
              return (
                <button
                  key={font.id}
                  type="button"
                  className={cx('v2-seg-btn', active && 'is-active')}
                  data-v2-font-option={font.id}
                  aria-pressed={active}
                  style={{ fontFamily: font.id === 'serif' ? 'Georgia, "Songti SC", "SimSun", serif' : 'inherit' }}
                  onClick={() => emit({ font: font.id })}
                >
                  {zh ? font.label : font.labelEn}
                </button>
              )
            })}
          </div>
        </section>

        <div className="v2-settings-foot">
          <button
            type="button"
            className="v2-btn v2-btn-ghost"
            data-v2-action="reset-settings"
            onClick={() => { if (typeof onReset === 'function') onReset() }}
          >
            <IconReset size={15} />
            <span>{label(t, 'settings.reset', 'Reset to defaults')}</span>
          </button>
          <span className="v2-settings-hint">{label(t, 'settings.shortcuts', 'Ctrl/⌘ F search · Esc close')}</span>
        </div>
      </div>
    </aside>,
  )
}

/* ───────────────────────────── Toast ───────────────────────────── */

export function Toast({ message, onDone, theme, duration = 2400, instanceId = null, chromeStyle = null }) {
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  useEffect(() => {
    if (!message) return undefined
    const timer = window.setTimeout(() => {
      if (typeof doneRef.current === 'function') doneRef.current()
    }, duration)
    return () => window.clearTimeout(timer)
  }, [message, duration])

  if (!message) return null
  return portal(
    <div className="v2-toast" role="status" aria-live="polite" aria-atomic="true" data-v2-toast="" data-v2-instance={instanceId} data-v2-theme={theme} style={chromeStyle}>
      <span className="v2-toast-icon" aria-hidden="true"><IconCheck size={15} /></span>
      <span className="v2-toast-text">{message}</span>
    </div>,
  )
}

/* ─────────────────────── Selection quote action ─────────────────────── */

function clampNumber(value, min, max) {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

/** Position the quote pill just below (forward) or above (backward) the selection. */
function placeQuoteAction(anchor, width, height) {
  const gap = 8
  const pad = 8
  const viewportWidth = typeof window !== 'undefined' ? (window.innerWidth || document.documentElement.clientWidth || 0) : 0
  const viewportHeight = typeof window !== 'undefined' ? (window.innerHeight || document.documentElement.clientHeight || 0) : 0
  const pane = anchor.pane || { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight }
  const minLeft = Math.max(pane.left, 0) + pad
  const maxLeft = Math.min(pane.right, viewportWidth) - pad - width
  const minTop = Math.max(pane.top, 0) + pad
  const maxTop = Math.min(pane.bottom, viewportHeight) - pad - height
  const first = anchor.firstRect
  const last = anchor.lastRect
  const belowTop = last.bottom + gap
  const aboveTop = first.top - gap - height
  const belowFits = belowTop + height <= Math.min(pane.bottom, viewportHeight) - pad
  const aboveFits = aboveTop >= Math.max(pane.top, 0) + pad
  const preferAbove = anchor.direction === 'backward'
  let top
  let left
  if (preferAbove ? aboveFits : belowFits) {
    top = preferAbove ? aboveTop : belowTop
    left = preferAbove ? first.left : last.right - width
  } else if (preferAbove ? belowFits : aboveFits) {
    top = preferAbove ? belowTop : aboveTop
    left = preferAbove ? last.right - width : first.left
  } else {
    top = belowTop
    left = last.right - width
  }
  return {
    left: Math.round(clampNumber(left, minLeft, maxLeft)),
    top: Math.round(clampNumber(top, minTop, maxTop)),
  }
}

export function QuoteAction({ anchor, onQuote, t, theme, instanceId = null, chromeStyle = null }) {
  const ref = useRef(null)
  const [place, setPlace] = useState(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !anchor) return
    const rect = el.getBoundingClientRect()
    const next = placeQuoteAction(anchor, rect.width, rect.height)
    setPlace(previous => (
      previous && previous.left === next.left && previous.top === next.top ? previous : next
    ))
  }, [anchor])

  const style = {
    ...chromeStyle,
    left: (place ? place.left : -9999) + 'px',
    top: (place ? place.top : -9999) + 'px',
  }
  const actionLabel = label(t, 'quote.action', 'Quote text')
  return portal(
    <button
      type="button"
      ref={ref}
      className="v2-quote-action"
      data-v2-quote-action=""
      data-v2-instance={instanceId}
      data-v2-theme={theme}
      style={style}
      aria-label={actionLabel}
      title={label(t, 'quote.tooltip', 'Quote in chat')}
      onPointerDown={event => { event.preventDefault(); event.stopPropagation() }}
      onClick={event => {
        event.stopPropagation()
        if (typeof onQuote === 'function') onQuote()
      }}
    >
      <IconQuote size={15} />
      <span>{actionLabel}</span>
    </button>,
  )
}
