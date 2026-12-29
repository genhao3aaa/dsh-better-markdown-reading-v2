/**
 * Local image destinations for the document reader.
 *
 * DSH serves workspace files through its authenticated `/api/file` route. A
 * document preview receives a `file` resource whose live metadata carries the
 * source document's absolute path, so relative Markdown images must be joined
 * to that document's directory before the browser can request them. This
 * mirrors the host Markdown preview's path-image resolver without importing
 * host internals into the plugin bundle.
 */

const SCHEME_RE = /^[a-z][a-z\d+.-]*:/i
const WINDOWS_DRIVE_RE = /^[a-z]:[/\\]/i

/** Whether a path is absolute in either spelling accepted by the Host. */
function isAbsoluteFilePath(path) {
  return path.startsWith('/') || WINDOWS_DRIVE_RE.test(path) || path.startsWith('\\\\')
}

/** Parent directory prefix of a native file path, retaining its separator. */
function directoryOf(path) {
  const trimmed = path.replace(/[/\\]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1
  return trimmed.slice(0, cut)
}

/**
 * Build a URL for the authenticated file route.
 * @param base - HTTP(S) page base, including any deployment prefix, or dsh-app://app/.
 * @param path - absolute native file path.
 * @returns the route URL, or undefined when the transport/path cannot be served.
 */
export function fileMediaUrl(base, path) {
  const pageBase = typeof base === 'string' ? base : ''
  if (!/^https?:/i.test(pageBase) && !pageBase.startsWith('dsh-app://app/')) return undefined
  if (!isAbsoluteFilePath(path) || /^[/\\]{2}/.test(path) || /[\u0000-\u001f\u007f]/.test(path)) return undefined
  try {
    return new URL('api/file?path=' + encodeURIComponent(path), pageBase).href
  } catch (_error) {
    return undefined
  }
}

/**
 * Resolve one authored Markdown image destination.
 *
 * The return value distinguishes three cases:
 *  - `null`: not a local path (for example https:, data:, or an empty value),
 *    so markdown-it keeps the authored source untouched.
 *  - `{ local: true, url }`: a local file that can be requested from the Host.
 *  - `{ local: true }`: a local file that cannot be resolved yet or whose
 *    transport is unsupported; the reader shows its alt text instead of a
 *    broken image icon.
 *
 * Query and fragment suffixes are not filename components and are stripped.
 * URL escapes are decoded exactly once, then re-encoded by fileMediaUrl.
 * @param base - current document base URI.
 * @param documentPath - source document's absolute path from file metadata, when available.
 * @param destination - image destination exactly as authored in Markdown.
 */
export function resolveImageDestination(base, documentPath, destination) {
  const raw = typeof destination === 'string' ? destination : ''
  if (!raw) return null
  const suffix = raw.search(/[?#]/)
  let path
  try {
    path = decodeURIComponent(suffix === -1 ? raw : raw.slice(0, suffix))
  } catch (_error) {
    return { local: true }
  }
  if (!path) return { local: true }
  if (!WINDOWS_DRIVE_RE.test(path) && SCHEME_RE.test(path)) return null
  if (!isAbsoluteFilePath(path)) {
    if (typeof documentPath !== 'string' || !documentPath) return { local: true }
    path = directoryOf(documentPath) + path
  }
  const url = fileMediaUrl(base, path)
  return url ? { local: true, url } : { local: true }
}
