#!/usr/bin/env node
/**
 * Better Markdown Reading v2 - self-checks.
 *
 * Dependency-free: Node built-ins plus this project's own source modules.
 * Run with Node 24:  node scripts/check.mjs
 *
 * Sections: packaging manifest - build artifacts + vm syntax - architecture
 * guards (host internals, imports) - CSS guards (no sticky, content-visibility,
 * fixed chrome, contract classes) - reader structure - parser unit assertions
 * (fixtures, math/code placeholders, heading ids, stats, findMatches) -
 * settings defaults/persistence - documentation + icon.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { TextDecoder } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const exists = rel => fs.existsSync(path.join(root, rel))
const stat = rel => fs.statSync(path.join(root, rel))
const toPosix = p => p.split(path.sep).join('/')

const results = []
let currentSection = ''
function section(title) {
  currentSection = title
  console.log('\n== ' + title + ' ==')
}
function report(status, name, detail) {
  results.push({ section: currentSection, name, status, detail })
  if (status === 'pass') console.log('  PASS  ' + name + (detail ? '  [' + detail + ']' : ''))
  else if (status === 'fail') console.log('  FAIL  ' + name + '\n        ' + String(detail).split('\n').join('\n        '))
  else console.log('  SKIP  ' + name + '  [' + detail + ']')
}
function check(name, fn) {
  try {
    const detail = fn()
    report('pass', name, typeof detail === 'string' ? detail : '')
  } catch (err) {
    report('fail', name, err && err.message ? err.message : String(err))
  }
}
async function checkAsync(name, fn) {
  try {
    const detail = await fn()
    report('pass', name, typeof detail === 'string' ? detail : '')
  } catch (err) {
    report('fail', name, err && err.message ? err.message : String(err))
  }
}
function skip(name, why) { report('skip', name, why) }
function info(message) { console.log('  info  ' + message) }
function escapeRe(text) { return String(text).replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') }

// ---------------------------------------------------------------------------
// Source helpers
// ---------------------------------------------------------------------------

/** Blank out JS comments while preserving strings, templates and newlines. */
function stripJsComments(source) {
  let out = ''
  let i = 0
  const n = source.length
  let prevSignificant = ''
  const regexPrefix = '(,=:[!&|?{};+-*%^~<>'
  while (i < n) {
    const c = source[i]
    const d = source[i + 1]
    if (c === '/' && d === '/') {
      while (i < n && source[i] !== '\n') { out += ' '; i++ }
      continue
    }
    if (c === '/' && d === '*') {
      out += '  '
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' '
        i++
      }
      if (i < n) { out += '  '; i += 2 }
      continue
    }
    if (c === "'" || c === '"' || c === '\u0060') {
      const quote = c
      out += c
      i++
      while (i < n) {
        const ch = source[i]
        if (ch === '\\') {
          out += ch
          i++
          if (i < n) { out += source[i]; i++ }
          continue
        }
        out += ch
        i++
        if (ch === quote) break
      }
      prevSignificant = 'x'
      continue
    }
    if (c === '/' && (prevSignificant === '' || regexPrefix.includes(prevSignificant))) {
      // Regex literal: copy until the closing slash outside a character class.
      let j = i + 1
      let inClass = false
      let closed = false
      while (j < n) {
        const ch = source[j]
        if (ch === '\\') { j += 2; continue }
        if (ch === '[') inClass = true
        else if (ch === ']') inClass = false
        else if (ch === '/' && !inClass) { closed = true; j++; break }
        else if (ch === '\n') break
        j++
      }
      if (closed) {
        while (j < n && /[a-z]/i.test(source[j])) j++
        out += source.slice(i, j)
        i = j
        prevSignificant = 'x'
        continue
      }
    }
    out += c
    i++
    if (!/\s/.test(c)) prevSignificant = c
  }
  return out
}

function stripCssComments(css) { return css.replace(/\/\*[\s\S]*?\*\//g, '') }

/** Slice one exported function component out of a stripped module source. */
function exportedFunctionBody(source, name) {
  const marker = 'export function ' + name
  const start = source.indexOf(marker)
  if (start < 0) return ''
  const next = source.indexOf('\nexport function ', start + marker.length)
  return source.slice(start, next < 0 ? undefined : next)
}

/** Flatten a flat/at-rule-nested stylesheet into selector + declaration rules. */
function parseCssRules(css) {
  const src = stripCssComments(css)
  const rules = []
  const stack = []
  let buf = ''
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') {
      const prelude = buf.trim()
      buf = ''
      const at = prelude.startsWith('@')
      const isKeyframes = /^@(?:-(?:webkit|moz|o)-)?keyframes\b/i.test(prelude)
      const container = at && (/^@(?:media|supports|layer|container|document|scope|starting-style)\b/i.test(prelude) || isKeyframes)
      stack.push({ prelude, at, container, declaration: !at || (!container && !isKeyframes), body: '' })
    } else if (ch === '}') {
      const top = stack.pop()
      if (top && top.declaration && !top.at) {
        const insideOnlyContainers = stack.every(frame => frame.container || frame.at)
        if (insideOnlyContainers) rules.push({ selector: top.prelude, body: top.body, context: stack.map(frame => frame.prelude) })
      }
      buf = ''
    } else if (ch === ';' && stack.length === 0) {
      buf = ''
    } else {
      buf += ch
      if (stack.length > 0) stack[stack.length - 1].body += ch
    }
  }
  return rules
}

function parseDeclarations(body) {
  const parts = []
  let part = ''
  let depth = 0
  for (const ch of body) {
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ';' && depth === 0) { parts.push(part); part = '' } else part += ch
  }
  if (part.trim()) parts.push(part)
  const map = {}
  for (const item of parts) {
    const idx = item.indexOf(':')
    if (idx === -1) continue
    const prop = item.slice(0, idx).trim().toLowerCase()
    const value = item.slice(idx + 1).trim()
    if (prop) map[prop] = value
  }
  return map
}

function classTokenRe(cls) { return new RegExp('\\.' + escapeRe(cls) + '(?![A-Za-z0-9_-])') }

/** Rules whose selector contains every given class token; aggregated declarations. */
function collectDecls(rules, classes) {
  const matched = rules.filter(rule => classes.every(cls => classTokenRe(cls).test(rule.selector)))
  const decls = {}
  for (const rule of matched) {
    const parsed = parseDeclarations(rule.body)
    for (const prop of Object.keys(parsed)) {
      if (!decls[prop]) decls[prop] = []
      decls[prop].push(parsed[prop])
    }
  }
  return { matched, decls }
}

function walkFiles(dirRel, filter) {
  const out = []
  const abs = path.join(root, dirRel)
  if (!fs.existsSync(abs)) return out
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = dirRel + '/' + entry.name
    if (entry.isDirectory()) out.push(...walkFiles(rel, filter))
    else if (filter(rel)) out.push(rel)
  }
  return out
}

function hasAny(text, needles) { return needles.some(needle => text.includes(needle)) }

// ---------------------------------------------------------------------------
// Packaging: manifest
// ---------------------------------------------------------------------------
section('Packaging: manifest + exports')

let pkg = null
check('package.json is valid JSON with v2 identity', () => {
  pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.name, 'dsh-better-markdown-reading-v2')
  assert.match(pkg.version, /^2\.\d+\.\d+$/)
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.license, 'MIT')
  assert.ok(typeof pkg.description === 'string' && pkg.description.length > 20, 'description missing')
  return pkg.name + '@' + pkg.version
})

if (pkg) {
  check('exports targets exist on disk and required entry points are declared', () => {
    assert.ok(pkg.exports && typeof pkg.exports === 'object', 'exports missing')
    for (const [key, target] of Object.entries(pkg.exports)) {
      assert.equal(typeof target, 'string', 'exports[' + key + '] should be a string path')
      assert.ok(target.startsWith('./'), 'exports[' + key + '] should start with ./')
      const rel = target.slice(2)
      assert.ok(exists(rel), 'exports[' + key + '] -> ' + rel + ' does not exist')
    }
    for (const key of ['.', './client', './cordis.patch.yml', './icon', './package.json']) {
      assert.ok(key in pkg.exports, 'required export missing: ' + key)
    }
    assert.equal(pkg.exports['.'], './lib/index.js')
    assert.equal(pkg.exports['./client'], './lib/client.js')
    return Object.keys(pkg.exports).length + ' exports'
  })


  check('every runtime export target is covered by package.json "files"', () => {
    const files = Array.isArray(pkg.files) ? pkg.files : []
    const covered = rel => files.some(entry => {
      const clean = String(entry).replace(/^\.\//, '').replace(/\/$/, '')
      if (clean === rel) return true
      if (rel.startsWith(clean + '/')) return true
      if (clean.includes('*')) {
        const re = new RegExp('^' + escapeRe(clean).replace(/\\\*/g, '.*') + '$')
        return re.test(rel)
      }
      return false
    })
    const exportedFiles = Object.values(pkg.exports).map(target => target.slice(2)).filter(rel => rel !== 'package.json')
    const missing = exportedFiles.filter(rel => !covered(rel))
    assert.ok(missing.length === 0, 'export targets not listed in files: ' + missing.join(', '))
    for (const req of ['lib/index.js', 'lib/client.js', 'icon.svg', 'cordis.patch.yml', 'README.md', 'README.zh.md', 'LICENSE', 'docs/DESIGN.md', 'scripts/build.mjs', 'scripts/check.mjs']) {
      assert.ok(covered(req), '"files" does not cover ' + req)
    }
    const absent = files.filter(entry => !String(entry).includes('*') && !exists(String(entry).replace(/^\.\//, '').replace(/\/$/, '')))
    assert.ok(absent.length === 0, '"files" entries missing on disk: ' + absent.join(', '))
    return files.length + ' entries'
  })

  check('npm scripts: build / build:watch / check / test', () => {
    assert.ok(pkg.scripts && typeof pkg.scripts === 'object')
    assert.equal(pkg.scripts.build, 'node scripts/build.mjs')
    assert.equal(pkg.scripts['build:watch'], 'node scripts/build.mjs --watch')
    assert.equal(pkg.scripts.check, 'node scripts/check.mjs')
    assert.equal(pkg.scripts.test, 'node scripts/check.mjs')
    return 'build, build:watch, check, test'
  })

  check('DSH manifest: bundle patch + web client injection', () => {
    assert.equal(pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch, './cordis.patch.yml')
    assert.ok(pkg.dsh && pkg.dsh.client && pkg.dsh.client.platform === 'web', 'dsh.client.platform must be web')
    assert.ok(Array.isArray(pkg.dsh.client.inject) && pkg.dsh.client.inject.length >= 3, 'dsh.client.inject must list host services')
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar-documentpreview'), 'must inject the document preview service')
    return pkg.dsh.client.inject.length + ' injected services'
  })

  check('engines.dsh and cordis peer range are declared', () => {
    assert.equal(pkg.engines && pkg.engines.dsh, '>=0.3.0-rc.1 <0.5.0-0')
    assert.match(pkg.peerDependencies && pkg.peerDependencies['@deepseek-ai/cordis'], /^>=4\.0\.1 <5$/)
    return 'dsh ' + pkg.engines.dsh
  })

  check('runtime dependencies are empty (everything is bundled or a peer)', () => {
    const deps = Object.keys(pkg.dependencies || {})
    assert.ok(deps.length === 0, 'runtime dependencies found: ' + deps.join(', ') + '; client code is bundled by esbuild')
    const allDeps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })
    assert.ok(!allDeps.includes('@deepseek-ai/dsh-client-ui-primitives'), 'host ui-primitives must never be a dependency')
    return 'dependencies: none; ' + Object.keys(pkg.devDependencies || {}).length + ' devDependencies'
  })

  check('cordis.patch.yml inserts the v2 row with matching package name', () => {
    const patch = stripCssComments(read('cordis.patch.yml'))
    assert.match(patch, /^\s*-\s*insert:/m, 'patch must contain an insert list')
    assert.match(patch, /id:\s*better-markdown-reading-v2\b/, 'patch row id must be better-markdown-reading-v2')
    assert.match(patch, new RegExp('name:\\s*[\'"]?' + escapeRe(pkg.name) + '[\'"]?'), 'patch row name must equal package name')
    return 'id=better-markdown-reading-v2, name=' + pkg.name
  })

  const hasLocaleExport = Object.keys(pkg.exports || {}).some(key => key.includes('locale'))
  if (!hasLocaleExport) {
    info('No ./locale/*.json display metadata: DSH Plugins falls back to package name + description for the bundle row/icon.')
  }
}

// ---------------------------------------------------------------------------
// Build artifacts + bundle syntax (vm)
// ---------------------------------------------------------------------------
section('Build artifacts + bundle syntax (vm)')

let clientCode = ''
let clientCss = ''
let captured = null

check('lib/index.js and lib/client.js exist and are non-trivial', () => {
  assert.ok(exists('lib/index.js'), 'lib/index.js missing - run node scripts/build.mjs')
  assert.ok(exists('lib/client.js'), 'lib/client.js missing - run node scripts/build.mjs')
  const hostBytes = stat('lib/index.js').size
  const clientBytes = stat('lib/client.js').size
  assert.ok(hostBytes > 50, 'lib/index.js is suspiciously small (' + hostBytes + ' B)')
  assert.ok(clientBytes > 10000, 'lib/client.js is suspiciously small (' + clientBytes + ' B)')
  return 'index.js ' + hostBytes + ' B, client.js ' + clientBytes + ' B'
})

check('lib/client.js compiles as JavaScript with vm.Script', () => {
  clientCode = read('lib/client.js')
  new vm.Script(clientCode, { filename: 'lib/client.js' })
  return (clientCode.length / 1024).toFixed(0) + ' KiB source'
})

check('client bundle registers id, factory and embedded stylesheet via window.__ModuleLoader__ (vm sandbox)', () => {
  assert.ok(clientCode, 'lib/client.js is empty or missing')
  const sandbox = { window: { __ModuleLoader__: { load(definition) { captured = definition } } } }
  vm.runInNewContext(clientCode, sandbox, { filename: 'lib/client.js', timeout: 5000 })
  assert.ok(captured, 'window.__ModuleLoader__.load was not called by lib/client.js')
  assert.equal(captured.id, pkg.name, 'module id must equal the package name')
  assert.equal(typeof captured.factory, 'function', 'factory must be a function')
  assert.equal(typeof captured.meta, 'function', 'meta must be a function')
  const meta = captured.meta()
  assert.ok(meta && meta.stylesheets && typeof meta.stylesheets === 'object', 'meta() must expose stylesheets')
  const key = Object.keys(meta.stylesheets).find(name => name.endsWith('styles.css'))
  assert.ok(key, 'no styles.css entry in meta().stylesheets')
  clientCss = meta.stylesheets[key].text()
  assert.equal(typeof clientCss, 'string')
  assert.ok(clientCss.length > 1000, 'embedded stylesheet is too small')
  return 'id=' + captured.id + ', ' + key + ' (' + clientCss.length + ' chars)'
})

check('embedded stylesheet exactly equals src/client/styles.css (build is current)', () => {
  assert.ok(clientCss, 'no embedded stylesheet extracted from lib/client.js')
  assert.equal(clientCss, read('src/client/styles.css'), 'lib/client.js embeds stale CSS - run node scripts/build.mjs')
  return clientCss.length + ' chars'
})

await checkAsync('lib/index.js imports as ESM and exports name + apply', async () => {
  const url = pathToFileURL(path.join(root, 'lib/index.js')).href + '?check=' + Date.now()
  const mod = await import(url)
  assert.equal(typeof mod.apply, 'function', 'lib/index.js must export apply()')
  assert.equal(mod.name, 'better-markdown-reading-v2', 'host plugin name must be better-markdown-reading-v2')
  return 'name=' + mod.name + ', apply=' + typeof mod.apply
})

check('build artifacts are newer than the sources they bundle', () => {
  const clientMtime = stat('lib/client.js').mtimeMs
  const hostMtime = stat('lib/index.js').mtimeMs
  const clientInputs = walkFiles('src/client', rel => /\.(jsx?|css)$/.test(rel))
  const stale = []
  for (const rel of clientInputs) if (stat(rel).mtimeMs > clientMtime + 20) stale.push(rel + ' -> lib/client.js')
  if (stat('src/index.js').mtimeMs > hostMtime + 20) stale.push('src/index.js -> lib/index.js')
  assert.ok(stale.length === 0, 'stale build (' + stale.join(', ') + '); run node scripts/build.mjs')
  return clientInputs.length + ' client inputs'
})

// ---------------------------------------------------------------------------
// Architecture guards: host internals + import allowlist
// ---------------------------------------------------------------------------
section('Architecture guards: no host markdown internals')

const sourceTextFiles = walkFiles('src', rel => /\.(jsx?|css)$/.test(rel))
const libFiles = ['lib/index.js', 'lib/client.js']
const forbiddenReferences = [
  ['host MarkdownText', /\bMarkdownText\b/],
  ['host ui-primitives package', /dsh-client-ui-primitives/],
  ['Shiki', /\bshiki\b/i],
]

for (const [label, pattern] of forbiddenReferences) {
  check('no ' + label + ' in src/ or built lib/', () => {
    const hits = []
    for (const rel of [...sourceTextFiles, ...libFiles]) {
      if (!exists(rel)) continue
      const raw = read(rel)
      const code = /\.css$/.test(rel) ? stripCssComments(raw) : stripJsComments(raw)
      const match = code.match(pattern)
      if (match) {
        const line = code.slice(0, match.index).split('\n').length
        hits.push(rel + ':' + line + ' (' + match[0] + ')')
      }
    }
    assert.ok(hits.length === 0, 'forbidden reference(s): ' + hits.join(', '))
    return sourceTextFiles.length + libFiles.length + ' files scanned'
  })
}

const ALLOWED_BARE = new Set(['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'katex', 'markdown-it', 'highlight.js'])
function bareRoot(spec) {
  return spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
}

check('client sources import only local modules and bundled packages (never @deepseek-ai host modules)', () => {
  const jsFiles = sourceTextFiles.filter(rel => /\.(jsx?)$/.test(rel))
  const problems = []
  const seen = new Set()
  const importRe = /(?:^|[^\w$.])(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|(?:^|[^\w$.])(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const rel of jsFiles) {
    const code = stripJsComments(read(rel))
    let m
    importRe.lastIndex = 0
    while ((m = importRe.exec(code))) {
      const spec = m[1] || m[2]
      seen.add(spec)
      if (spec.startsWith('.')) {
        const base = path.resolve(path.dirname(path.join(root, rel)), spec)
        const ok = fs.existsSync(base) || fs.existsSync(base + '.js') || fs.existsSync(base + '.jsx') || fs.existsSync(base + '.json')
        if (!ok) problems.push(rel + ': unresolved local import ' + spec)
        continue
      }
      if (spec.startsWith('@deepseek-ai/')) problems.push(rel + ': host module import ' + spec)
      else if (!ALLOWED_BARE.has(bareRoot(spec))) problems.push(rel + ': unexpected package import ' + spec)
    }
  }
  assert.ok(problems.length === 0, problems.join('; '))
  return [...seen].sort().join(', ')
})

check('client bundle requires only allowed external modules', () => {
  assert.ok(clientCode, 'lib/client.js is empty or missing')
  const code = stripJsComments(clientCode)
  const required = new Set()
  const re = /(?:^|[^\w$.])require\(\s*["']([^"']+)["']\s*\)/g
  let m
  while ((m = re.exec(code))) required.add(m[1])
  const allowed = new Set(['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'])
  const bad = [...required].filter(spec => !allowed.has(spec))
  assert.ok(bad.length === 0, 'unexpected external require(s): ' + bad.join(', ') + ' (host internals must not be externalised or required)')
  return required.size ? [...required].sort().join(', ') : 'none (fully bundled)'
})

// ---------------------------------------------------------------------------
// CSS guards
// ---------------------------------------------------------------------------
section('CSS guards: virtualization, fixed chrome, no sticky')

const cssSource = exists('src/client/styles.css') ? read('src/client/styles.css') : ''
const css = clientCss || cssSource
let rules = []

check('styles.css exists and parses into a meaningful rule set', () => {
  assert.ok(cssSource.length > 1000, 'src/client/styles.css is too small')
  rules = parseCssRules(cssSource)
  assert.ok(rules.length >= 40, 'only ' + rules.length + ' CSS rules parsed - styles.css incomplete or unsupported syntax')
  return rules.length + ' rules'
})

check('no position: sticky (or -webkit-sticky) anywhere in the stylesheet', () => {
  const offenders = []
  for (const [label, text] of [['src/client/styles.css', cssSource], ['embedded CSS in lib/client.js', clientCss]]) {
    if (!text) continue
    const code = stripCssComments(text)
    const m = code.match(/(?:^|[;{\s])position\s*:\s*(?:-webkit-)?sticky\b/i)
    if (m) {
      const line = code.slice(0, m.index).split('\n').length
      offenders.push(label + ':' + line + ' (' + m[0].trim() + ')')
    }
  }
  assert.ok(offenders.length === 0, 'sticky positioning is forbidden inside the host scroller: ' + offenders.join(', '))
  return 'source + embedded CSS clean'
})

check('no sticky positioning in inline styles / client JavaScript', () => {
  const files = sourceTextFiles.filter(rel => /\.(jsx?)$/.test(rel))
  const hits = []
  for (const rel of files) {
    const code = stripJsComments(read(rel))
    const re = /\bsticky\b/gi
    let m
    while ((m = re.exec(code))) hits.push(rel + ':' + code.slice(0, m.index).split('\n').length)
  }
  assert.ok(hits.length === 0, 'sticky token found in client JS: ' + hits.join(', '))
  return files.length + ' JS/JSX files'
})

check('every .v2-block declares content-visibility: auto + contain-intrinsic-size: auto <estimate>', () => {
  const { matched, decls } = collectDecls(rules, ['v2-block'])
  assert.ok(matched.length > 0, 'no .v2-block rule found in styles.css')
  const cv = decls['content-visibility'] || []
  assert.ok(cv.some(value => /^auto\b/i.test(value)), '.v2-block must declare content-visibility: auto (found: ' + JSON.stringify(cv) + ')')
  const cis = decls['contain-intrinsic-size'] || []
  assert.ok(cis.some(value => /^auto\b/i.test(value)), '.v2-block must declare contain-intrinsic-size: auto <estimate> (found: ' + JSON.stringify(cis) + ')')
  return matched.length + ' .v2-block rule(s)'
})

check('per-type contain-intrinsic-size estimates match the spec', () => {
  const expected = { heading: '56px', code: '240px', math: '96px', table: '220px', list: '120px', blockquote: '120px', hr: '40px', anchor: '0px' }
  const missing = []
  for (const [type, px] of Object.entries(expected)) {
    const typeRe = new RegExp('data-v2-type\\s*=\\s*["\']?' + type + '["\']?')
    const typeRules = rules.filter(rule => typeRe.test(rule.selector))
    const values = []
    for (const rule of typeRules) {
      const parsed = parseDeclarations(rule.body)
      if (parsed['contain-intrinsic-size']) values.push(parsed['contain-intrinsic-size'])
      if (parsed['--v2-block-estimate']) values.push(parsed['--v2-block-estimate'])
    }
    // Also accept an estimate declared through a custom property on the block rule.
    if (!values.join(' ').includes(px)) missing.push(type + '=' + px)
  }
  assert.ok(missing.length === 0, 'missing/incorrect intrinsic-size estimate(s): ' + missing.join(', '))
  return Object.keys(expected).length + ' block types'
})

check('persistent chrome (progress, dock, panel, toast) is position: fixed', () => {
  const targets = ['v2-progress', 'v2-dock', 'v2-panel', 'v2-toast', 'v2-quote-action']
  const problems = []
  for (const cls of targets) {
    const { matched, decls } = collectDecls(rules, [cls])
    if (!matched.length) { problems.push('.' + cls + ' has no CSS rule'); continue }
    if (!(decls.position || []).some(value => /^fixed\b/i.test(value))) problems.push('.' + cls + ' lacks position: fixed')
  }
  assert.ok(problems.length === 0, problems.join('; '))
  return targets.map(cls => '.' + cls).join(', ')
})

check('reader chrome stays above rightbar content but below all DSH host overlays', () => {
  assert.match(cssSource, /--v2-z-dock:\s*62;/, 'dock layer must sit above rightbar floats (60) / gesture shield (61) and below app-cast (65)')
  assert.match(cssSource, /--v2-z-progress:\s*62;/, 'progress layer token missing')
  assert.match(cssSource, /--v2-z-panel:\s*63;/, 'panel layer token missing')
  assert.match(cssSource, /--v2-z-toast:\s*64;/, 'toast layer token missing')
  assert.match(cssSource, /--v2-z-quote:\s*64;/, 'quote action layer token missing')
  assert.match(cssSource, /\.v2-progress\s*\{[^}]*z-index:\s*var\(--v2-z-progress\)/)
  assert.match(cssSource, /\.v2-dock\s*\{[^}]*z-index:\s*var\(--v2-z-dock\)/)
  assert.match(cssSource, /\.v2-panel\s*\{[^}]*z-index:\s*var\(--v2-z-panel\)/)
  assert.match(cssSource, /\.v2-toast\s*\{[^}]*z-index:\s*var\(--v2-z-toast\)/)
  assert.match(cssSource, /\.v2-quote-action\s*\{[^}]*z-index:\s*var\(--v2-z-quote\)/)
  assert.match(cssSource, /\.v2-dock\.v2-toolbar\s*\{[^}]*z-index:\s*var\(--v2-z-dock\)/)
  const high = [...stripCssComments(cssSource).matchAll(/z-index:\s*(\d+)/g)].map(m => Number(m[1])).filter(n => n >= 65)
  assert.deepEqual(high, [], 'no reader z-index may reach host overlays (>=65): ' + high.join(', '))
  return 'dock/progress 62 < panel 63 < toast/quote 64; uses the free band above rightbar 60/shield 61 and below app-cast 65, DockKit menus 70/71, modals 1000 and host menus/toasts 1100'
})

const CONTRACT_CLASSES = [
  'v2-reader', 'v2-hero', 'v2-title', 'v2-stats', 'v2-blocks', 'v2-block', 'v2-footer', 'v2-empty',
  'v2-code', 'v2-code-lang', 'v2-copy', 'v2-math-inline', 'v2-math-block',
  'v2-anchor',
  'v2-progress', 'v2-progress-fill', 'v2-dock', 'v2-dock-btn', 'v2-panel', 'v2-panel-head', 'v2-panel-close',
  'v2-outline-item', 'v2-outline-level-1', 'v2-outline-level-2', 'v2-outline-level-3', 'v2-outline-level-4', 'v2-outline-level-5', 'v2-outline-level-6',
  'v2-search-input', 'v2-search-count', 'v2-search-actions', 'v2-btn', 'v2-settings-row', 'v2-theme-grid',
  'v2-theme-card', 'v2-range', 'v2-toast', 'v2-flash', 'v2-quote-action',
]
check('CSS class contract from SPEC is present (including .is-active / .is-copied states)', () => {
  const code = stripCssComments(cssSource)
  const missing = CONTRACT_CLASSES.filter(cls => !classTokenRe(cls).test(code))
  for (const combo of [['v2-outline-item', 'is-active'], ['v2-theme-card', 'is-active'], ['v2-copy', 'is-copied']]) {
    if (!new RegExp('\\.' + combo[0] + '(?![A-Za-z0-9_-])[^{,]*\\.' + combo[1] + '(?![A-Za-z0-9_-])').test(code)) missing.push('.' + combo.join('.') + ' state')
  }
  assert.ok(missing.length === 0, 'missing CSS contract selector(s): ' + missing.join(', '))
  return CONTRACT_CLASSES.length + ' classes + 3 state selectors'
})

check('prefers-reduced-motion handling is present', () => {
  assert.match(stripCssComments(cssSource), /@media[^{]*prefers-reduced-motion\s*:\s*reduce/, 'add a @media (prefers-reduced-motion: reduce) block')
  return 'media query present'
})

// ---------------------------------------------------------------------------
// Settings: defaults, themes, CSS vars, persistence
// ---------------------------------------------------------------------------
section('Settings: defaults, themes, CSS vars, persistence')

function withLocalStorage(stub, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage')
  const previous = had ? Object.getOwnPropertyDescriptor(globalThis, 'localStorage') : null
  try {
    if (stub === undefined) {
      try { delete globalThis.localStorage } catch (error) { /* ignore */ }
    } else {
      Object.defineProperty(globalThis, 'localStorage', { value: stub, configurable: true, writable: true })
    }
    return fn()
  } finally {
    if (had && previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else { try { delete globalThis.localStorage } catch (error) { /* ignore */ } }
  }
}

function makeMemoryStorage() {
  const store = new Map()
  return {
    store,
    getItem(key) { return store.has(key) ? store.get(key) : null },
    setItem(key, value) { store.set(key, String(value)) },
    removeItem(key) { store.delete(key) },
  }
}

function tokenKey(theme, token) {
  // Accept kebab-case keys (code-bg), camelCase keys (codeBg) or nested tokens.
  const camel = token.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
  for (const holder of [theme, theme.tokens, theme.colors]) {
    if (!holder || typeof holder !== 'object') continue
    if (typeof holder[token] === 'string') return holder[token]
    if (typeof holder[camel] === 'string') return holder[camel]
  }
  return null
}

function relativeLuminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim())
  if (!m) return null
  const channels = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}
function contrastRatio(a, b) {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  if (la === null || lb === null) return null
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

let settingsApi = null
await checkAsync('settings.js imports cleanly in Node and exports the SPEC API', async () => {
  const url = pathToFileURL(path.join(root, 'src/client/settings.js')).href + '?check=' + Date.now()
  settingsApi = await import(url)
  for (const name of ['THEMES', 'DEFAULT_SETTINGS', 'loadSettings', 'saveSettings', 'buildCssVars']) {
    assert.ok(name in settingsApi, 'missing export: ' + name)
  }
  return 'THEMES, DEFAULT_SETTINGS, loadSettings, saveSettings, buildCssVars'
})

if (settingsApi) {
  check('DEFAULT_SETTINGS matches the spec exactly', () => {
    assert.deepEqual({ ...settingsApi.DEFAULT_SETTINGS }, { theme: 'paper', fontSize: 17, lineHeight: 1.8, contentWidth: 760, font: 'sans' })
    return 'paper / 17px / 1.8 / 760 / sans'
  })

  check('THEMES cover paper, sepia, light, dark and every required token', () => {
    const themes = settingsApi.THEMES
    assert.ok(Array.isArray(themes), 'THEMES must be an array')
    const ids = themes.map(theme => theme.id)
    for (const id of ['paper', 'sepia', 'light', 'dark']) assert.ok(ids.includes(id), 'missing theme: ' + id)
    const tokens = ['bg', 'fg', 'muted', 'border', 'accent', 'link', 'code-bg', 'code-fg', 'panel-bg', 'hover', 'selection', 'quote-bg', 'shadow']
    for (const theme of themes) {
      for (const field of ['name', 'nameEn']) assert.ok(typeof theme[field] === 'string' && theme[field].length > 0, theme.id + ' missing ' + field)
      for (const token of tokens) {
        const value = tokenKey(theme, token)
        assert.ok(typeof value === 'string' && value.length > 0, theme.id + ' missing theme token ' + token)
      }
    }
    return ids.join(', ')
  })

  check('every theme meets WCAG AA (>= 4.5:1) for body, muted, link and accent-button text', () => {
    const pairs = [['fg', 'bg', 4.5], ['muted', 'bg', 4.5], ['link', 'bg', 4.5], ['accentContrast', 'accent', 4.5], ['codeFg', 'codeBg', 4.5]]
    const problems = []
    for (const theme of settingsApi.THEMES) {
      for (const [fgToken, bgToken, minimum] of pairs) {
        const fg = tokenKey(theme, fgToken)
        const bg = tokenKey(theme, bgToken)
        const ratio = contrastRatio(fg, bg)
        if (ratio === null) continue
        if (ratio < minimum) problems.push(theme.id + ' ' + fgToken + '/' + bgToken + ' = ' + ratio.toFixed(2) + ' < ' + minimum)
      }
    }
    assert.ok(problems.length === 0, problems.join('; '))
    return settingsApi.THEMES.length + ' themes x 5 contrast pairs'
  })

  check('buildCssVars maps settings + theme tokens to --v2-* custom properties', () => {
    const vars = settingsApi.buildCssVars(settingsApi.DEFAULT_SETTINGS)
    assert.ok(vars && typeof vars === 'object', 'buildCssVars must return an object')
    const required = ['--v2-bg', '--v2-fg', '--v2-muted', '--v2-border', '--v2-accent', '--v2-link', '--v2-code-bg', '--v2-code-fg', '--v2-panel-bg', '--v2-hover', '--v2-selection', '--v2-quote-bg', '--v2-shadow', '--v2-font-size', '--v2-line-height', '--v2-content-width']
    for (const key of required) assert.ok(typeof vars[key] === 'string' && vars[key].length > 0, 'missing CSS variable ' + key)
    assert.equal(vars['--v2-font-size'], '17px')
    assert.equal(vars['--v2-line-height'], '1.8')
    assert.equal(vars['--v2-content-width'], '760px')
    const darkVars = settingsApi.buildCssVars({ ...settingsApi.DEFAULT_SETTINGS, theme: 'dark', fontSize: 21, lineHeight: 2, contentWidth: 820 })
    assert.notEqual(darkVars['--v2-bg'], vars['--v2-bg'], 'dark theme must change --v2-bg')
    assert.equal(darkVars['--v2-font-size'], '21px')
    assert.equal(darkVars['--v2-line-height'], '2')
    assert.equal(darkVars['--v2-content-width'], '820px')
    return Object.keys(vars).length + ' variables'
  })

  check('normalizeSettings clamps out-of-range values and falls back for unknown ids', () => {
    const normalize = settingsApi.normalizeSettings
    assert.equal(typeof normalize, 'function', 'normalizeSettings helper missing')
    const clamped = normalize({ theme: 'neon', font: 'comic', fontSize: 999, lineHeight: -3, contentWidth: 99999 })
    assert.equal(clamped.theme, 'paper')
    assert.equal(clamped.font, 'sans')
    assert.equal(clamped.fontSize, 24)
    assert.equal(clamped.lineHeight, 1.5)
    assert.equal(clamped.contentWidth, 980)
    const partial = normalize({ theme: 'dark' })
    assert.deepEqual(partial, { theme: 'dark', fontSize: 17, lineHeight: 1.8, contentWidth: 760, font: 'sans' })
    return 'clamped: 24px / 1.5 / 980'
  })

  check('loadSettings is safe without localStorage and returns defaults', () => {
    const loaded = withLocalStorage(undefined, () => settingsApi.loadSettings())
    assert.deepEqual(loaded, { ...settingsApi.DEFAULT_SETTINGS })
    return 'defaults without storage'
  })

  check('saveSettings -> loadSettings round-trips through localStorage', () => {
    const storage = makeMemoryStorage()
    withLocalStorage(storage, () => {
      const saved = settingsApi.saveSettings({ ...settingsApi.DEFAULT_SETTINGS, theme: 'dark', fontSize: 21, lineHeight: 2, contentWidth: 820 })
      assert.notEqual(saved, false, 'saveSettings reported failure')
      assert.ok(storage.store.size >= 1, 'saveSettings wrote nothing')
      const loaded = settingsApi.loadSettings()
      assert.deepEqual(loaded, { theme: 'dark', fontSize: 21, lineHeight: 2, contentWidth: 820, font: 'sans' })
    })
    return 'theme/fontSize/lineHeight/contentWidth persisted'
  })

  check('corrupted JSON and throwing storage fall back to defaults without throwing', () => {
    const storage = makeMemoryStorage()
    withLocalStorage(storage, () => {
      settingsApi.saveSettings(settingsApi.DEFAULT_SETTINGS)
      for (const key of storage.store.keys()) storage.store.set(key, '{not json')
      assert.deepEqual(settingsApi.loadSettings(), { ...settingsApi.DEFAULT_SETTINGS })
    })
    const throwing = {
      getItem() { throw new Error('storage blocked') },
      setItem() { throw new Error('quota exceeded') },
    }
    const result = withLocalStorage(throwing, () => {
      const loaded = settingsApi.loadSettings()
      const saved = settingsApi.saveSettings(settingsApi.DEFAULT_SETTINGS)
      return { loaded, saved }
    })
    assert.deepEqual(result.loaded, { ...settingsApi.DEFAULT_SETTINGS })
    assert.notEqual(result.saved, true, 'saveSettings must report failure when setItem throws')
    return 'corrupt JSON + throwing getItem/setItem handled'
  })
}

// ---------------------------------------------------------------------------
// Documentation + display assets
// ---------------------------------------------------------------------------
section('Documentation + display assets')

function stripMarkdownCode(markdown) {
  return markdown.replace(/^ {0,3}(?:\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}(?:\x60{3,}|~{3,})\s*$/gm, '').replace(/\x60[^\x60\n]*\x60/g, '')
}
function localMarkdownLinks(markdown) {
  const text = stripMarkdownCode(markdown)
  const links = []
  const re = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  let m
  while ((m = re.exec(text))) {
    let target = m[1].replace(/^<|>$/g, '')
    if (/^(?:https?:|mailto:|data:|#)/i.test(target)) continue
    target = target.split('#')[0]
    if (!target) continue
    links.push(target)
  }
  return links
}

check('README.zh.md is the primary README and documents the full product', () => {
  const text = read('README.zh.md')
  assert.ok(text.length > 3500, 'README.zh.md is too short (' + text.length + ' chars)')
  const required = ['安装', '功能', '性能', '键盘', '架构', '已知', '限制']
  const missing = required.filter(word => !text.includes(word))
  assert.ok(missing.length === 0, 'README.zh.md missing section keyword(s): ' + missing.join(', '))
  for (const needle of ['添加', '插件', 'content-visibility', 'KaTeX', 'highlight.js', 'markdown-it', 'Ctrl', 'Esc']) {
    assert.ok(text.includes(needle), 'README.zh.md should mention ' + needle)
  }
  assert.match(text, /\[English\]\(README\.md\)/, 'README.zh.md must link to README.md')
  assert.match(text, /(本地|目录|local)/i, 'README.zh.md should explain local-directory install')
  return text.length + ' chars'
})

check('README.md mirrors the Chinese README in English', () => {
  const text = read('README.md')
  assert.ok(text.length > 3000, 'README.md is too short (' + text.length + ' chars)')
  const required = ['Install', 'Features', 'Performance', 'Keyboard', 'Architecture', 'Known limits']
  const missing = required.filter(word => !text.toLowerCase().includes(word.toLowerCase()))
  assert.ok(missing.length === 0, 'README.md missing section keyword(s): ' + missing.join(', '))
  for (const needle of ['Plugins', 'content-visibility', 'KaTeX', 'highlight.js', 'markdown-it', 'Ctrl', 'Esc']) {
    assert.ok(text.includes(needle), 'README.md should mention ' + needle)
  }
  assert.match(text, /\[中文\]\(README\.zh\.md\)/, 'README.md must link to README.zh.md')
  return text.length + ' chars'
})

check('docs/DESIGN.md explains the architecture and performance rationale', () => {
  const text = read('docs/DESIGN.md')
  assert.ok(text.length > 1800, 'docs/DESIGN.md is too short (' + text.length + ' chars)')
  const required = ['markdown-it', 'content-visibility', 'IntersectionObserver', 'KaTeX', 'highlight.js', '160', 'v2-block']
  const missing = required.filter(word => !text.includes(word))
  assert.ok(missing.length === 0, 'docs/DESIGN.md missing topic(s): ' + missing.join(', '))
  assert.match(text, /(requestAnimationFrame|rAF)/, 'DESIGN.md should explain the rAF scroll path')
  assert.match(text, /createPortal|document\.body|portal/i, 'DESIGN.md should explain portalled fixed chrome')
  return text.length + ' chars'
})

check('docs are clean UTF-8 with one H1, unique H2s, no mojibake and no duplicated blocks', () => {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const problems = []
  for (const rel of ['README.zh.md', 'README.md', 'docs/DESIGN.md', 'docs/SPEC.md']) {
    const buf = fs.readFileSync(path.join(root, rel))
    let text
    try { text = decoder.decode(buf) } catch (error) { problems.push(rel + ': invalid UTF-8'); continue }
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) problems.push(rel + ': unexpected UTF-8 BOM')
    if (buf.includes(0)) problems.push(rel + ': NUL byte')
    const lines = text.split('\n')
    const h1 = lines.filter(line => /^# /.test(line))
    if (h1.length !== 1) problems.push(rel + ': expected exactly 1 H1, found ' + h1.length)
    const h2 = lines.filter(line => /^## /.test(line)).map(line => line.slice(3).trim())
    const duplicates = [...new Set(h2.filter((title, i) => h2.indexOf(title) !== i))]
    if (duplicates.length) problems.push(rel + ': duplicate H2 section(s): ' + duplicates.join(', '))
    const mojibake = text.match(/(?:\uFFFD|鈥|锛|銆|缂|璇|鎴|锟|斤拷|路 绮|绮捐)/)
    if (mojibake) problems.push(rel + ': mojibake/replacement character near ' + JSON.stringify(mojibake[0]))
    const maxLine = lines.reduce((max, line) => Math.max(max, line.length), 0)
    if (maxLine > 2000) problems.push(rel + ': suspiciously long line (' + maxLine + ' chars - likely duplicated/interleaved content)')
    if (!text.endsWith('\n')) problems.push(rel + ': missing trailing newline')
    const titleOccurrences = text.split('Better Markdown Reading v2').length - 1
    if (titleOccurrences > 2) problems.push(rel + ': title text occurs ' + titleOccurrences + ' times (possible duplication)')
  }
  assert.ok(problems.length === 0, problems.join('; '))
  return 'READMEs + DESIGN + SPEC: valid UTF-8, 1 H1, unique H2s, no mojibake, max line <= 2000'
})

check('all local markdown links in READMEs and DESIGN.md resolve to existing files', () => {
  const broken = []
  for (const rel of ['README.zh.md', 'README.md', 'docs/DESIGN.md']) {
    const text = read(rel)
    for (const target of localMarkdownLinks(text)) {
      let decoded = target
      try { decoded = decodeURIComponent(target) } catch (error) { /* keep raw */ }
      const resolved = path.resolve(path.dirname(path.join(root, rel)), decoded)
      if (!fs.existsSync(resolved)) broken.push(rel + ' -> ' + target)
    }
  }
  assert.ok(broken.length === 0, 'broken local link(s): ' + broken.join(', '))
  return 'README.zh.md, README.md, docs/DESIGN.md'
})

check('LICENSE is MIT and matches package.json license', () => {
  const license = read('LICENSE')
  assert.match(license, /^MIT License\b/)
  assert.match(license, /Permission is hereby granted, free of charge/)
  assert.ok(pkg && pkg.license === 'MIT', 'package.json license must be MIT')
  return 'MIT, ' + license.length + ' chars'
})

check('icon.svg is an original, self-contained 36x36 mark', () => {
  const svg = read('icon.svg').trim()
  assert.match(svg, /^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, 'icon.svg must be an SVG with the SVG namespace')
  assert.match(svg, /viewBox="0 0 36 36"/, 'icon.svg must use a 36x36 viewBox')
  assert.ok(!/<script\b/i.test(svg), 'icon.svg must not contain scripts')
  assert.ok(!/<image\b/i.test(svg), 'icon.svg must not embed raster images')
  assert.ok(!/\b(?:href|xlink:href)\s*=\s*["']https?:/i.test(svg), 'icon.svg must not reference remote resources')
  assert.ok(!/url\(\s*["']?https?:/i.test(svg), 'icon.svg must not reference remote resources')
  assert.ok(!/@import\b/i.test(svg), 'icon.svg must not import external CSS')
  assert.ok(Buffer.byteLength(svg, 'utf8') <= 256 * 1024, 'icon.svg exceeds the 256 KiB icon limit')
  assert.ok(Buffer.byteLength(svg, 'utf8') > 400, 'icon.svg looks empty')
  return Buffer.byteLength(svg, 'utf8') + ' B'
})

// ---------------------------------------------------------------------------
// Parser: parseDocument + findMatches (pure, runs in Node)
// ---------------------------------------------------------------------------
section('Parser: parseDocument + findMatches')

let parserApi = null
await checkAsync('parser.js imports in Node and exports parseDocument + findMatches', async () => {
  const url = pathToFileURL(path.join(root, 'src/client/parser.js')).href + '?check=' + Date.now()
  parserApi = await import(url)
  assert.equal(typeof parserApi.parseDocument, 'function', 'parseDocument must be exported')
  assert.equal(typeof parserApi.findMatches, 'function', 'findMatches must be exported')
  return 'parseDocument, findMatches'
})

let imageApi = null
await checkAsync('images.js resolves local destinations through the authenticated file route', async () => {
  const url = pathToFileURL(path.join(root, 'src/client/images.js')).href + '?check=' + Date.now()
  imageApi = await import(url)
  assert.equal(typeof imageApi.resolveImageDestination, 'function', 'resolveImageDestination must be exported')
  const { resolveImageDestination } = imageApi
  const httpBase = 'http://127.0.0.1:51187/'
  const dir = 'D:\\Research_Work\\氨硼烷与ML\\氨硼烷五篇精读讲义\\'
  const docPath = dir + '05_Cu-CAAC催化氨硼烷水解双核机理_NJC2026_讲义.md'
  const expected = name => httpBase + 'api/file?path=' + encodeURIComponent(dir + name)

  const relative = resolveImageDestination(httpBase, docPath, 'images/NJC2026_fig6.png')
  assert.equal(relative.local, true)
  assert.equal(relative.url, expected('images/NJC2026_fig6.png'))
  assert.ok(relative.url.includes('%E6%B0%A8%E7%A1%BC%E7%83%B7'), 'CJK directory must be URL-encoded')

  const desktop = resolveImageDestination('dsh-app://app/', docPath, 'images/NJC2026_fig6.png')
  assert.equal(desktop.url, 'dsh-app://app/api/file?path=' + encodeURIComponent(dir + 'images/NJC2026_fig6.png'))

  const encoded = resolveImageDestination(httpBase, docPath, 'images/my%20figure.png?raw=1#top')
  assert.equal(encoded.url, expected('images/my figure.png'), 'decode once, strip query/fragment, re-encode')
  const parent = resolveImageDestination(httpBase, docPath, '../shared/fig.png')
  assert.equal(parent.url, expected('../shared/fig.png'))

  const absolute = resolveImageDestination(httpBase, '', 'D:\\figures\\absolute.png')
  assert.equal(absolute.url, httpBase + 'api/file?path=' + encodeURIComponent('D:\\figures\\absolute.png'))
  assert.equal(resolveImageDestination(httpBase, docPath, 'https://example.org/a.png'), null)
  assert.equal(resolveImageDestination(httpBase, docPath, 'data:image/png;base64,AAAA'), null)
  assert.deepEqual(resolveImageDestination(httpBase, '', 'images/NJC2026_fig6.png'), { local: true })
  assert.deepEqual(resolveImageDestination('about:blank', docPath, 'images/NJC2026_fig6.png'), { local: true })
  assert.deepEqual(resolveImageDestination(httpBase, docPath, 'images/bad%zz.png'), { local: true })
  return 'relative/parent/encoded/absolute/CJK paths; HTTP + dsh-app bases; remote/data untouched; unresolved fallback'
})

if (parserApi) {
  const { parseDocument, findMatches } = parserApi
  const ZERO_STATS = { words: 0, cjk: 0, units: 0, minutes: 0 }
  const statsOf = out => ({ words: out.stats.words, cjk: out.stats.cjk, units: out.stats.units, minutes: out.stats.minutes })
  const FENCE = '\x60'.repeat(3)

  function countLiteral(blocks, query) {
    const pattern = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'gi')
    let count = 0
    for (const block of blocks) {
      pattern.lastIndex = 0
      let m
      while ((m = pattern.exec(block.text || '')) !== null) {
        if (m[0] === '') { pattern.lastIndex++; continue }
        count++
      }
    }
    return count
  }

  check('empty, whitespace-only, frontmatter-only and null inputs give zero blocks/headings/stats', () => {
    const cases = [
      ['empty string', ''],
      ['whitespace only', '  \n\t \n\n '],
      ['frontmatter only', '---\ntitle: x\n---\n\n'],
      ['null', null],
    ]
    for (const [label, input] of cases) {
      const out = parseDocument(input)
      assert.ok(Array.isArray(out.blocks), label + ': blocks must be an array')
      assert.ok(Array.isArray(out.headings), label + ': headings must be an array')
      assert.equal(out.blocks.length, 0, label + ': blocks')
      assert.equal(out.headings.length, 0, label + ': headings')
      assert.deepEqual(statsOf(out), ZERO_STATS, label + ': stats')
    }
    return 'empty / whitespace / frontmatter-only / null'
  })

  const inlineText = [
    '---',
    'title: Inline checks',
    '---',
    '',
    '# Title *one* with $x^2$ and \x60code\x60',
    '',
    'First paragraph with **bold**, *em*, ~~strike~~, [link](https://example.com/a?b=1) and $a+b$ then <not-html> & text.',
    '',
    '![alt text](img/pic.png)',
    '',
    '## Second Heading',
    '',
    FENCE + 'js',
    'const a = 1 < 2 && 3 > 2',
    'console.log("hi")',
    FENCE,
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '- [x] done item',
    '- [ ] todo item',
    '',
    '1. one',
    '2. two',
    '',
    '> quote **bold** with $y$',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '---',
    '',
    'Last paragraph with https://example.org/docs and \x60inline code\x60.',
    '',
  ].join('\n')
  const inlineDoc = parseDocument(inlineText)

  check('inline fixture: block sequence, ids and heading objects', () => {
    assert.deepEqual(
      inlineDoc.blocks.map(block => block.type),
      ['heading', 'paragraph', 'paragraph', 'heading', 'code', 'math', 'list', 'list', 'blockquote', 'table', 'hr', 'paragraph'],
      'block type sequence',
    )
    for (let i = 0; i < inlineDoc.blocks.length; i++) {
      assert.equal(inlineDoc.blocks[i].index, i, 'block index ' + i)
      assert.equal(inlineDoc.blocks[i].id, 'v2-b-' + i, 'block id ' + i)
    }
    assert.deepEqual(inlineDoc.headings, [
      { id: 'v2-h-0', level: 1, text: 'Title one with x^2 and code', html: 'Title one with <span class="v2-math-inline" data-v2-tex="x^2"></span> and code', blockIndex: 0 },
      { id: 'v2-h-1', level: 2, text: 'Second Heading', html: 'Second Heading', blockIndex: 3 },
    ])
    assert.match(inlineDoc.blocks[0].html, /^<h1 id="v2-h-0">Title <em>one<\/em> with <span class="v2-math-inline" data-v2-tex="x\^2"><\/span> and <code>code<\/code><\/h1>/)
    assert.match(inlineDoc.blocks[3].html, /^<h2 id="v2-h-1">Second Heading<\/h2>/)
    assert.equal(inlineDoc.headings[0].text, inlineDoc.blocks[0].text, 'heading.text must equal block.text')
    return '12 blocks, 2 headings, heading ids v2-h-0/v2-h-1'
  })

  check('inline fixture: code fence placeholder, escaping and no eager highlight', () => {
    const code = inlineDoc.blocks[4]
    assert.equal(code.type, 'code')
    assert.equal(code.lang, 'js')
    assert.equal(code.text, 'const a = 1 < 2 && 3 > 2\nconsole.log("hi")')
    assert.equal(code.html, '<pre class="v2-code" data-v2-lang="js"><code class="v2-code-raw">const a = 1 &lt; 2 &amp;&amp; 3 &gt; 2\nconsole.log("hi")</code></pre>')
    assert.ok(!code.html.includes('hljs'), 'code must not be highlighted at parse time')
    assert.ok(!code.html.includes('<span'), 'code placeholder must stay raw')
    return 'js fence -> v2-code / v2-code-raw, escaped, unhighlighted'
  })

  check('inline fixture: block/inline math placeholders and raw TeX text', () => {
    const math = inlineDoc.blocks[5]
    assert.equal(math.type, 'math')
    assert.equal(math.html, '<div class="v2-math-block" data-v2-tex="E = mc^2"></div>')
    assert.equal(math.text, 'E = mc^2')
    const paragraph = inlineDoc.blocks[1]
    assert.ok(paragraph.html.includes('<span class="v2-math-inline" data-v2-tex="a+b"></span>'), 'inline math placeholder missing')
    assert.ok(paragraph.text.includes('a+b'), 'inline TeX must be in block.text for search')
    assert.ok(!paragraph.text.includes('$a+b$'), 'raw $ delimiters must not survive in plain text')
    assert.ok(inlineDoc.blocks[8].html.includes('<span class="v2-math-inline" data-v2-tex="y"></span>'), 'inline math inside blockquote')
    assert.ok(!inlineDoc.blocks[1].html.includes('katex'), 'math must not be typeset at parse time')
    return 'block math + inline math placeholders; TeX in block.text'
  })

  check('outline formulas: headings keep inert TeX placeholders while plain text stays searchable', () => {
    const doc = parseDocument([
      '## 4.4 \\(\\mathrm{pH}_{1/2}\\) 与 **选择性** 萃取',
      '',
      '### A & <b>B</b> $x<y$',
      '',
      '## Plain heading',
    ].join('\n'))
    const formula = doc.headings[0]
    assert.equal(formula.text, '4.4 \\mathrm{pH}_{1/2} 与 选择性 萃取', 'heading.text keeps raw TeX and flattened prose')
    assert.equal(formula.html, '4.4 <span class="v2-math-inline" data-v2-tex="\\mathrm{pH}_{1/2}"></span> 与 选择性 萃取', 'heading.html keeps a math placeholder and flattens emphasis')
    assert.ok(!/<em>|<strong>/.test(formula.html), 'outline HTML must not nest formatting markup inside the item button')
    assert.ok(!/katex/.test(formula.html), 'heading HTML must stay inert until the panel opens')
    const escaped = doc.headings[1]
    assert.equal(escaped.html, 'A &amp; &lt;b&gt;B&lt;/b&gt; <span class="v2-math-inline" data-v2-tex="x&lt;y"></span>', 'raw HTML is escaped and TeX attribute is escaped')
    assert.equal(doc.headings[2].html, 'Plain heading')
    const block = doc.blocks[0]
    assert.match(block.html, /<span class="v2-math-inline" data-v2-tex="\\mathrm\{pH\}_\{1\/2\}"><\/span>/, 'article heading keeps its live placeholder')
    assert.ok(!doc.headings.some(h => h.text.includes('$')), 'plain heading text must not keep delimiters')
    return 'heading.html holds escaped prose + inert placeholders; no formatting wrappers, no eager KaTeX'
  })

  check('math delimiters: attribute escaping, prices, escaped dollars and inline $$...$$', () => {
    const attrDoc = parseDocument('$$x < y & z$$\n\nA $p < q & r$ b')
    assert.equal(attrDoc.blocks[0].html, '<div class="v2-math-block" data-v2-tex="x &lt; y &amp; z"></div>')
    assert.equal(attrDoc.blocks[0].text, 'x < y & z')
    assert.equal(attrDoc.blocks[1].html, '<p>A <span class="v2-math-inline" data-v2-tex="p &lt; q &amp; r"></span> b</p>\n')
    assert.equal(attrDoc.blocks[1].text, 'A p < q & r b')
    const priceDoc = parseDocument('Price is $5 and $10. Costs \\$5 and \\$6. inline $x$2 stays.')
    assert.equal(priceDoc.blocks.length, 1, 'price text should stay a single paragraph')
    assert.ok(!priceDoc.blocks[0].html.includes('v2-math'), 'currency-like dollars must not become math')
    assert.ok(priceDoc.blocks[0].text.includes('Costs $5 and $6.'), 'escaped dollars should render literally')
    const displayDoc = parseDocument('Before $$x^2$$ after')
    assert.equal(displayDoc.blocks.length, 1)
    assert.ok(displayDoc.blocks[0].html.includes('data-v2-tex="x^2"'), 'inline $$ should still be a math placeholder')
    assert.ok(displayDoc.blocks[0].text.includes('x^2'), 'inline $$ TeX must be searchable')
    return 'escaped attrs; $5 / \\$5 / $x$2 stay plain; $$ in paragraph handled'
  })

  check('extended math: \\(...\\), \\[...\\], padded $ x $, Typora $ blocks and currency safety', () => {
    const paren = parseDocument('Inline \\(a^2+b^2=c^2\\) and \\(x\\).')
    assert.equal(paren.blocks.length, 1)
    assert.equal((paren.blocks[0].html.match(/class="v2-math-inline"/g) || []).length, 2, 'two \\(...\\) placeholders')
    assert.ok(paren.blocks[0].html.includes('data-v2-tex="a^2+b^2=c^2"'))
    assert.equal(paren.blocks[0].text, 'Inline a^2+b^2=c^2 and x.')
    const heading = parseDocument('# Energy \\(E=mc^2\\)')
    assert.equal(heading.headings[0].text, 'Energy E=mc^2')
    assert.ok(heading.blocks[0].html.includes('v2-math-inline'))

    const bracket = parseDocument('\\[\nE = mc^2\n\\]\n\nBefore \\[y=2\\] after')
    assert.equal(bracket.blocks[0].type, 'math')
    assert.equal(bracket.blocks[0].html, '<div class="v2-math-block" data-v2-tex="E = mc^2"></div>')
    assert.equal(bracket.blocks[1].text, 'Before y=2 after')
    assert.ok(bracket.blocks[1].html.includes('v2-math-display'))

    const blocks = parseDocument('$\nK = \\frac{a}{b}\n$\n\n$  [\\mathrm{H^+}] = C\n $\n\n$  x = 1 $')
    assert.deepEqual(blocks.blocks.map(b => b.type), ['math', 'math', 'math'])
    assert.equal(blocks.blocks[0].text, 'K = \\frac{a}{b}')
    assert.equal(blocks.blocks[1].text, '[\\mathrm{H^+}] = C')
    assert.equal(blocks.blocks[2].text, 'x = 1')
    assert.equal(blocks.blocks[0].html, '<div class="v2-math-block" data-v2-tex="K = \\frac{a}{b}"></div>')

    const tight = parseDocument('$2\\mathrm{Fe^{3+}}+\\mathrm{Sn^{2+}}\\rightleftharpoons\n$')
    assert.equal(tight.blocks.length, 1)
    assert.equal(tight.blocks[0].type, 'math')
    assert.ok(tight.blocks[0].text.startsWith('2\\mathrm{Fe^{3+}}'))

    const padded = parseDocument('Value $ x^2 + y^2 $ end, and $z$.')
    assert.equal((padded.blocks[0].html.match(/class="v2-math-inline"/g) || []).length, 2, 'two inline math spans')
    assert.ok(padded.blocks[0].html.includes('data-v2-tex="x^2 + y^2"'))
    assert.ok(padded.blocks[0].html.includes('data-v2-tex="z"'))

    const prices = parseDocument('Price is $5 and $10. Costs \\$5 and \\$6. inline $x$2 stays.')
    assert.ok(!prices.blocks[0].html.includes('v2-math'), 'currency-like dollars must stay text')
    return 'paren/bracket inline+block, Typora dollar blocks, tight block, padded inline; currency safe'
  })

  check('extended math: environments, blockquote prefixes and code safety', () => {
    const env = parseDocument('\\begin{equation}\nE = mc^2\n\\end{equation}')
    assert.equal(env.blocks[0].type, 'math')
    assert.equal(env.blocks[0].text, '\\begin{equation}E = mc^2\\end{equation}')
    assert.ok(env.blocks[0].html.includes('\\begin{equation}'))
    const align = parseDocument('\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}')
    assert.equal(align.blocks[0].type, 'math')
    assert.ok(align.blocks[0].text.includes('\\begin{align}a &= b \\\\'))
    const multi = parseDocument('\\begin{multline}\na+b\\\\\nc\n\\end{multline}')
    assert.ok(multi.blocks[0].text.includes('\\begin{gathered}'))
    assert.ok(multi.blocks[0].text.includes('\\end{gathered}'))
    const quoted = parseDocument('> Inline \\(x\\)\n>\n> \\[\n> E=mc^2\n> \\]\n\n> $\n> K = 1\n> $\n')
    assert.equal(quoted.blocks.length, 2)
    assert.ok(quoted.blocks[0].html.includes('data-v2-tex="E=mc^2"'), 'blockquote bracket content must strip > prefixes')
    assert.ok(quoted.blocks[1].html.includes('data-v2-tex="K = 1"'))
    const tick = String.fromCharCode(96)
    const safe = parseDocument(tick + '\\(x\\)' + tick + ' and ' + tick + '\\[y\\]' + tick + '\n\n' + tick + tick + tick + 'md\n\\(a\\)\n\\[\nb\n\\]\n$\nc\n$\n' + tick + tick + tick + '\n')
    assert.ok(!safe.blocks[0].html.includes('v2-math'), 'inline code must not become math')
    assert.equal(safe.blocks[1].type, 'code')
    assert.ok(!safe.blocks[1].html.includes('v2-math'), 'fenced code must not become math')
    return 'equation/align/multline mapping; blockquote prefixes stripped; code spans/fences safe'
  })

  check('inline fixture: task list, ordered list, blockquote, table and hr', () => {
    const task = inlineDoc.blocks[6]
    assert.equal(task.type, 'list')
    assert.ok(task.html.includes('<ul class="v2-task-list">'), 'task list class missing')
    assert.equal((task.html.match(/type="checkbox"/g) || []).length, 2, 'two task checkboxes expected')
    assert.ok(task.html.includes('disabled checked aria-label="Completed task"'), 'checked checkbox missing')
    assert.ok(task.html.includes('disabled aria-label="Incomplete task"'), 'unchecked checkbox missing')
    assert.equal(task.text, 'done item\ntodo item')
    assert.ok(!task.text.includes('[x]'), 'task markers must be stripped from plain text')
    const ordered = inlineDoc.blocks[7]
    assert.equal(ordered.type, 'list')
    assert.ok(ordered.html.includes('<ol>') && ordered.html.includes('<li>one</li>') && ordered.html.includes('<li>two</li>'))
    const quote = inlineDoc.blocks[8]
    assert.equal(quote.type, 'blockquote')
    assert.ok(quote.html.includes('<blockquote>') && quote.html.includes('<strong>bold</strong>'))
    assert.equal(quote.text, 'quote bold with y')
    const table = inlineDoc.blocks[9]
    assert.equal(table.type, 'table')
    assert.ok(table.html.includes('<table>') && table.html.includes('<th>Col A</th>') && table.html.includes('<td>1</td>'))
    assert.equal(table.text, 'Col A\nCol B\n1\n2')
    const hr = inlineDoc.blocks[10]
    assert.equal(hr.type, 'hr')
    assert.ok(hr.html.includes('<hr'), 'hr markup missing')
    assert.equal(hr.text, '')
    return 'task list (2 inputs), ordered list, blockquote, table, hr'
  })

  check('inline fixture: strong/em/strike/links/images and html:false escaping', () => {
    const paragraph = inlineDoc.blocks[1]
    assert.ok(paragraph.html.includes('<strong>bold</strong>') && paragraph.html.includes('<em>em</em>') && paragraph.html.includes('<s>strike</s>'), 'inline formatting missing')
    assert.ok(paragraph.html.includes('href="https://example.com/a?b=1" target="_blank" rel="noreferrer noopener"'), 'link must open in a new tab with safe rel')
    assert.ok(paragraph.html.includes('&lt;not-html&gt;') && paragraph.html.includes('&amp; text'), 'raw HTML must be escaped')
    assert.ok(!paragraph.html.includes('<not-html>'), 'raw HTML must never be emitted')
    assert.equal(paragraph.text, 'First paragraph with bold, em, strike, link and a+b then <not-html> & text.')
    assert.ok(!paragraph.text.includes('https://example.com'), 'markdown link destinations must not be in plain text')
    const imageBlock = inlineDoc.blocks[2]
    assert.equal(imageBlock.type, 'paragraph')
    assert.ok(imageBlock.html.includes('src="img/pic.png"') && imageBlock.html.includes('alt="alt text"'), 'image markup missing')
    assert.ok(imageBlock.html.includes('loading="lazy"') && imageBlock.html.includes('decoding="async"'), 'images must be lazy + async decoded')
    assert.equal(imageBlock.text, 'alt text')
    const last = inlineDoc.blocks[11]
    assert.ok(last.html.includes('<a href="https://example.org/docs" target="_blank" rel="noreferrer noopener">https://example.org/docs</a>'), 'linkify must produce a safe link')
    assert.ok(last.html.includes('<code>inline code</code>'), 'inline code markup missing')
    assert.equal(last.text, 'Last paragraph with https://example.org/docs and inline code.')
    return 'gfm inline formatting, safe links, lazy images, escaped HTML'
  })

  check('anchors: pure empty anchors become invisible jump targets without swallowing list content', () => {
    const source = [
      '- [One](#s1)',
      '- [Two](#s2)',
      '',
      '- bullet before anchor',
      '<a id="s2"></a>',
      '## 2 Heading',
      '',
      '## 3 Heading <a name="s3"></a>',
      '',
      '<a id="a"></a><a id="b"></a>',
      '',
      'Para <a id="inline"></a> tail',
    ].join('\n')
    const out = parseDocument(source)
    const anchorBlocks = out.blocks.filter(block => block.type === 'anchor')
    assert.equal(anchorBlocks.length, 2, 'standalone anchor lines must become their own zero-height blocks')
    assert.ok(anchorBlocks.every(block => block.text === ''), 'anchor blocks must contribute no visible text')
    assert.ok(anchorBlocks[0].html.includes('id="s2"') && anchorBlocks[0].html.includes('data-v2-anchor="1"'), 's2 anchor missing')
    assert.equal((anchorBlocks[0].html.match(/class="v2-anchor"/g) || []).length, 1, 's2 should be one anchor span')
    assert.ok(anchorBlocks[1].html.includes('id="a"') && anchorBlocks[1].html.includes('id="b"'), 'multiple anchors missing')
    const headingTwo = out.blocks.find(block => block.type === 'heading' && block.text === '2 Heading')
    assert.ok(headingTwo, 'heading after anchor missing')
    assert.equal(out.blocks[out.blocks.indexOf(headingTwo) - 1].type, 'anchor', 'anchor must precede the heading as its own block')
    const list = out.blocks.find(block => block.type === 'list')
    assert.ok(!list.html.includes('class="v2-anchor"'), 'anchor line after a list must not remain trapped inside a list item')
    const headingThree = out.blocks.find(block => block.type === 'heading' && block.text === '3 Heading')
    assert.ok(headingThree && headingThree.html.includes('<span class="v2-anchor" id="s3"'), 'inline heading anchor missing')
    assert.ok(headingThree.html.includes('3 Heading <span'), 'heading content must stay visible before its hidden anchor')
    assert.deepEqual(out.headings.map(heading => heading.text), ['2 Heading', '3 Heading'], 'heading text must exclude anchors')
    const paragraph = out.blocks.find(block => block.type === 'paragraph' && block.text.includes('Para'))
    assert.ok(paragraph && paragraph.html.includes('v2-anchor" id="inline"'), 'inline paragraph anchor missing')
    assert.ok(!paragraph.text.includes('<a'), 'inline anchor markup must not leak into searchable text')
    return 'standalone/multiple/heading/inline anchors hidden; list preserved; heading text clean'
  })

  check('anchors: unsafe or non-empty raw HTML stays escaped; code samples stay literal', () => {
    const raw = [
      '<a id="x" onclick="alert(1)"></a>',
      '<a id="x" href="javascript:alert(1)"></a>',
      '<a id="x">visible</a>',
      '<a id="x" style="color:red"></a>',
      '<script>alert(1)</script>',
      '<a id="mid"></a><script>alert(1)</script>',
      '<a id="bad id"></a>',
    ].join('\n\n')
    const out = parseDocument(raw)
    const allHtml = out.blocks.map(block => block.html).join('\n')
    assert.ok(!allHtml.includes('<a '), 'unsafe raw anchor markup must never be emitted')
    assert.ok(!allHtml.includes('<script'), 'raw script markup must never be emitted')
    assert.ok(!allHtml.includes('<img'), 'raw image markup must never be emitted')
    assert.ok(out.blocks[0].html.includes('&lt;a id=&quot;x&quot; onclick=&quot;alert(1)&quot;&gt;'), 'event-handler anchor must be escaped')
    assert.ok(allHtml.includes('&lt;a id=&quot;x&quot;&gt;visible&lt;/a&gt;'), 'non-empty anchor must remain visible escaped text')
    assert.ok(allHtml.includes('&lt;a id=&quot;x&quot; href=&quot;javascript:alert(1)&quot;&gt;'), 'href anchor must be escaped')
    assert.ok(allHtml.includes('&lt;a id=&quot;bad id&quot;&gt;'), 'unsafe id with whitespace must be escaped')
    assert.ok(allHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'script must be escaped')
    const mixed = out.blocks.find(block => block.html.includes('id="mid"'))
    assert.ok(mixed && mixed.html.includes('<span class="v2-anchor" id="mid"'), 'safe anchor beside unsafe HTML should still hide')
    assert.ok(mixed && mixed.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'unsafe HTML beside an anchor must stay escaped')

    const code = ['`<a id="inline-code"></a>`', '', FENCE + 'html', '<a id="inside"></a>', FENCE].join('\n')
    const codeDoc = parseDocument(code)
    const codeHtml = codeDoc.blocks.map(block => block.html).join('')
    assert.ok(!codeHtml.includes('v2-anchor'), 'anchors inside code must not become jump targets')
    assert.ok(codeDoc.blocks[0].html.includes('<code>&lt;a id=&quot;inline-code&quot;&gt;&lt;/a&gt;</code>'), 'inline-code anchor sample must stay literal')
    const fenced = codeDoc.blocks.find(block => block.type === 'code')
    assert.ok(fenced && fenced.text === '<a id="inside"></a>', 'fenced-code anchor sample must stay literal and not be isolated')
    return 'event/href/style/non-empty/script raw HTML escaped; adjacent safe anchor hidden; inline/fenced code literal'
  })

  check('anchors: hash-only links stay in-reader while external and file links keep target=_blank', () => {
    const doc = parseDocument('[one](#s1) [encoded](#%E4%B8%AD%E6%96%87) [top](#) [external](https://example.org/#s1) [relative](other.md#s1)')
    const html = doc.blocks[0].html
    assert.ok(html.includes('<a href="#s1" data-v2-anchor-link="s1">one</a>'), 'internal link missing data-v2-anchor-link or still has target=_blank')
    assert.ok(html.includes('href="#%E4%B8%AD%E6%96%87" data-v2-anchor-link="中文"'), 'encoded fragment must decode to the anchor id')
    assert.ok(html.includes('<a href="#" data-v2-anchor-link="">top</a>'), 'bare # link must be marked as top')
    assert.ok(html.includes('<a href="https://example.org/#s1" target="_blank" rel="noreferrer noopener">external</a>'), 'external fragment link must still open in a new tab')
    assert.ok(html.includes('<a href="other.md#s1" target="_blank" rel="noreferrer noopener">relative</a>'), 'relative file link must still open in a new tab')
    assert.equal((html.match(/data-v2-anchor-link=/g) || []).length, 3, 'only hash-only links should be marked internal')
    return '3 hash-only links marked for in-reader scroll; external/relative file links keep target=_blank'
  })

  check('images: parseDocument rewrites local sources with document context and preserves pure-parser output', () => {
    const source = '![图2 原文 Fig. 6：TS7 与 TS7-a 的失真-相互作用分析](images/NJC2026_fig6.png)'
    const httpBase = 'http://127.0.0.1:51187/'
    const dir = 'D:\\Research_Work\\氨硼烷与ML\\氨硼烷五篇精读讲义\\'
    const docPath = dir + '05_Cu-CAAC催化氨硼烷水解双核机理_NJC2026_讲义.md'

    const pure = parseDocument(source)
    assert.ok(pure.blocks[0].html.includes('src="images/NJC2026_fig6.png"'), 'pure parser keeps authored relative src')

    const resolved = parseDocument(source, { baseUri: httpBase, documentPath: docPath })
    const expected = httpBase + 'api/file?path=' + encodeURIComponent(dir + 'images/NJC2026_fig6.png')
    const html = resolved.blocks[0].html
    assert.ok(html.includes('src="' + expected + '"'), 'resolved local image src missing')
    assert.ok(html.includes('alt="图2 原文 Fig. 6：TS7 与 TS7-a 的失真-相互作用分析"'), 'image alt text missing')
    assert.ok(html.includes('loading="lazy"') && html.includes('decoding="async"'), 'resolved images stay lazy + async')
    assert.ok(!html.includes('v2-image-fallback'), 'resolved image must not render fallback alt')
    assert.equal(resolved.blocks[0].text, '图2 原文 Fig. 6：TS7 与 TS7-a 的失真-相互作用分析')
    assert.strictEqual(parseDocument(source, { baseUri: httpBase, documentPath: docPath }), resolved, 'resolved parse should hit the context-aware cache')
    return 'relative images rewrite to /api/file; lazy/alt preserved; pure parser unchanged'
  })

  check('images: unresolved local images degrade to alt text; remote images stay direct', () => {
    const pending = parseDocument('![图2 原文 Fig. 6](images/NJC2026_fig6.png)', {
      baseUri: 'http://127.0.0.1:51187/', documentPath: '',
    })
    assert.ok(pending.blocks[0].html.includes('<span class="v2-image-fallback">图2 原文 Fig. 6</span>'), 'unresolved local image should show alt text')
    assert.ok(!pending.blocks[0].html.includes('<img'), 'unresolved local image should not emit a broken img')

    const remote = parseDocument('![remote](https://example.org/figure.png)', {
      baseUri: 'http://127.0.0.1:51187/', documentPath: 'D:\\Lectures\\doc.md',
    })
    assert.ok(remote.blocks[0].html.includes('src="https://example.org/figure.png"'), 'remote HTTPS image src must stay direct')
    assert.ok(!remote.blocks[0].html.includes('v2-image-fallback'), 'remote image must not fall back')
    return 'pending local -> alt span; https untouched'
  })

  check('images: cache key separates identical text from different document directories', () => {
    const source = '![shared figure](images/figure.png)'
    const base = 'http://127.0.0.1:51187/'
    const a = parseDocument(source, { baseUri: base, documentPath: 'D:\\Lectures\\A\\a.md' })
    assert.strictEqual(parseDocument(source, { baseUri: base, documentPath: 'D:\\Lectures\\A\\a.md' }), a, 'same context should hit the cache')
    const b = parseDocument(source, { baseUri: base, documentPath: 'D:\\Lectures\\B\\b.md' })
    assert.ok(a.blocks[0].html.includes(encodeURIComponent('D:\\Lectures\\A\\images/figure.png')), 'A must resolve beside A')
    assert.ok(b.blocks[0].html.includes(encodeURIComponent('D:\\Lectures\\B\\images/figure.png')), 'B must resolve beside B')
    assert.ok(!b.blocks[0].html.includes(encodeURIComponent('D:\\Lectures\\A\\images/figure.png')), 'B must not reuse A cache entry')
    assert.notStrictEqual(a, b)
    return 'same text, different directories -> distinct resolved HTML'
  })

  check('frontmatter is stripped only at the start of the document', () => {
    const withHr = parseDocument('Intro\n\n---\n\nOutro')
    assert.deepEqual(withHr.blocks.map(block => block.type), ['paragraph', 'hr', 'paragraph'])
    const fm = parseDocument('---\ntitle: T\nauthor: A\n---\n\n# H')
    assert.equal(fm.blocks.length, 1)
    assert.equal(fm.blocks[0].type, 'heading')
    assert.equal(fm.blocks[0].text, 'H')
    assert.equal(fm.stats.words, 1, 'frontmatter must not count toward stats')
    return 'leading YAML removed; later --- stays <hr>'
  })

  check('stats: words / cjk / units / minutes follow the reading-time formula', () => {
    const statsText = [
      '---',
      'title: Ignored Frontmatter Words Here',
      '---',
      '',
      '# Heading Words',
      '',
      "Don't stop the 3 little pigs. It's 2026 and alpha-beta gamma.",
      '',
      '中文测试 与 English 混排。',
      '',
      FENCE + 'js',
      'const ignoredCodeWords = 12345',
      FENCE,
      '',
      '$$',
      'ignored math tokens',
      '$$',
      '',
      'Inline $ignored x$ math and \x60codeinline\x60 is counted.',
      '',
      '- list item words',
      '',
      '> quote words',
      '',
      '| Head | Cell |',
      '| --- | --- |',
      '| alpha | beta |',
      '',
    ].join('\n')
    const out = parseDocument(statsText)
    assert.deepEqual(statsOf(out), { words: 28, cjk: 7, units: 35, minutes: 1 })
    assert.equal(out.stats.units, out.stats.words + out.stats.cjk, 'units must be words + cjk')
    const cjk350 = parseDocument('中'.repeat(350)).stats
    assert.deepEqual({ ...cjk350 }, { words: 0, cjk: 350, units: 350, minutes: 1 })
    const cjk351 = parseDocument('中'.repeat(351)).stats
    assert.equal(cjk351.minutes, 2, 'CJK reading time rounds up at 350 chars')
    const words220 = parseDocument(Array.from({ length: 220 }, () => 'word').join(' ')).stats
    assert.equal(words220.words, 220)
    assert.equal(words220.minutes, 1, '220 words is still 1 minute')
    const words221 = parseDocument(Array.from({ length: 221 }, () => 'word').join(' ')).stats
    assert.equal(words221.minutes, 2, '221 words rounds up to 2 minutes')
    assert.deepEqual(statsOf(parseDocument('2026 42 3.14')), ZERO_STATS, 'digits alone are not words')
    const apostrophes = parseDocument("don't don\u2019t 2026 foo-bar").stats
    assert.equal(apostrophes.words, 4, 'in-word apostrophes join; hyphens split')
    return '28 words + 7 CJK -> 35 units / 1 min; 350/351 CJK and 220/221 words thresholds'
  })

  check('findMatches: literal, case-insensitive, non-overlapping, trimmed and per block', () => {
    const special = parseDocument('a.b aXb a$b (a+b) aaa aaaa\n\nalpha\n\nbeta')
    assert.deepEqual(special.blocks.map(block => block.text), ['a.b aXb a$b (a+b) aaa aaaa', 'alpha', 'beta'])
    const dot = findMatches(special.blocks, 'a.b')
    assert.equal(dot.length, 1, 'a.b must not be treated as a regex (aXb must not match)')
    assert.deepEqual({ blockIndex: dot[0].blockIndex, start: dot[0].start, end: dot[0].end, text: dot[0].text }, { blockIndex: 0, start: 0, end: 3, text: 'a.b' })
    assert.equal(findMatches(special.blocks, 'a+b').length, 1, 'a+b must be literal')
    assert.equal(findMatches(special.blocks, '(').length, 1, 'regex metacharacters must be literal')
    assert.equal(findMatches(special.blocks, 'a$b').length, 1, '$ must be literal')
    assert.deepEqual(findMatches(special.blocks, 'aa').map(m => [m.start, m.end]), [[18, 20], [22, 24], [24, 26]], 'non-overlapping left-to-right')
    assert.equal(findMatches(special.blocks, 'aaa').length, 2, 'non-overlapping aaa count')
    assert.equal(findMatches(special.blocks, 'alpha beta').length, 0, 'matches must not span blocks')
    assert.equal(findMatches(special.blocks, '  a.b  ').length, 1, 'query is trimmed')
    assert.deepEqual(findMatches(special.blocks, ''), [], 'empty query')
    assert.deepEqual(findMatches(special.blocks, '   '), [], 'blank query')
    assert.deepEqual(findMatches(special.blocks, null), [], 'null query')
    assert.deepEqual(findMatches(null, 'a.b'), [], 'non-array blocks')
    const cjk = parseDocument('中文测试，中文')
    const cjkHits = findMatches(cjk.blocks, '中文')
    assert.deepEqual(cjkHits.map(m => [m.start, m.end, m.text]), [[0, 2, '中文'], [5, 7, '中文']], 'CJK matches at UTF-16 offsets')
    return 'regex characters literal, non-overlap, trim, per-block, CJK offsets'
  })

  check('findMatches: original casing, code/math raw text included, link destinations excluded', () => {
    const linkDoc = parseDocument('See [label](https://example.com/hidden) and https://example.org/bare now.')
    assert.equal(findMatches(linkDoc.blocks, 'hidden').length, 0, 'markdown link destination must not be searchable')
    assert.equal(findMatches(linkDoc.blocks, 'label').length, 1, 'link label must be searchable')
    assert.equal(findMatches(linkDoc.blocks, 'https://example.org/bare').length, 1, 'linkified visible URL text is searchable')
    const mixed = parseDocument(FENCE + 'js\nconst ReplicaState = 1\n' + FENCE + '\n\n$$\\lambda_i$$\n\nText ReplicaState\n')
    assert.equal(mixed.blocks[0].type, 'code')
    assert.equal(mixed.blocks[1].type, 'math')
    const codeHits = findMatches(mixed.blocks, 'ReplicaState')
    assert.equal(codeHits.length, 2, 'code text + prose text should both match')
    assert.ok(codeHits.some(m => mixed.blocks[m.blockIndex].type === 'code'), 'code text must be searchable')
    assert.ok(findMatches(mixed.blocks, '\\lambda_i').some(m => mixed.blocks[m.blockIndex].type === 'math'), 'math TeX must be searchable')
    const caseDoc = parseDocument('Consensus consensus CONSENSUS')
    const hits = findMatches(caseDoc.blocks, 'consensus')
    assert.deepEqual(hits.map(m => m.text), ['Consensus', 'consensus', 'CONSENSUS'], 'match.text must preserve original casing')
    assert.equal(hits[1].start, 10)
    assert.equal(hits[1].end, 19)
    return 'casing preserved; code/math searchable; link href hidden'
  })

  const fixtureDirs = [path.join(root, 'bench', 'fixtures'), path.resolve(root, '..', 'dsh_bas_work', '.local', 'perf', 'fixtures')]
  const fixtureFile = name => fixtureDirs.map(dir => path.join(dir, name)).find(abs => fs.existsSync(abs)) || null
  const longPath = fixtureFile('long-doc.md')
  const smallPath = fixtureFile('small-doc.md')

  if (longPath) {
    const longText = fs.readFileSync(longPath, 'utf8')
    const longDoc = parseDocument(longText)

    check('long-doc.md fixture: 878 blocks, 163 headings and exact per-type breakdown', () => {
      assert.equal(longDoc.blocks.length, 878, 'block count')
      assert.equal(longDoc.headings.length, 163, 'heading count')
      const counts = {}
      for (const block of longDoc.blocks) counts[block.type] = (counts[block.type] || 0) + 1
      assert.deepEqual(counts, { heading: 163, blockquote: 21, paragraph: 569, code: 40, math: 20, list: 44, table: 21 }, 'per-type block counts')
      const levels = {}
      for (const heading of longDoc.headings) levels[heading.level] = (levels[heading.level] || 0) + 1
      assert.deepEqual(levels, { 1: 1, 2: 11, 3: 121, 4: 30 }, 'heading levels')
      for (let i = 0; i < longDoc.blocks.length; i++) {
        assert.equal(longDoc.blocks[i].id, 'v2-b-' + i, 'block id at ' + i)
        assert.equal(longDoc.blocks[i].index, i, 'block index at ' + i)
        assert.equal(typeof longDoc.blocks[i].html, 'string', 'block html at ' + i)
        assert.equal(typeof longDoc.blocks[i].text, 'string', 'block text at ' + i)
      }
      assert.equal(new Set(longDoc.blocks.map(block => block.id)).size, 878, 'block ids must be unique')
      return '878 blocks (heading 163, paragraph 569, code 40, math 20, list 44, table 21, blockquote 21)'
    })

    check('long-doc.md: heading ids v2-h-0..162 are sequential, unique and on the heading tags', () => {
      let occurrences = 0
      for (let i = 0; i < longDoc.headings.length; i++) {
        const heading = longDoc.headings[i]
        assert.equal(heading.id, 'v2-h-' + i, 'heading id at ' + i)
        assert.ok(heading.level >= 1 && heading.level <= 6, 'heading level at ' + i)
        assert.ok(heading.text.length > 0, 'heading text at ' + i)
        const block = longDoc.blocks[heading.blockIndex]
        assert.ok(block, 'heading blockIndex out of range at ' + i)
        assert.equal(block.type, 'heading', 'blockIndex must point at a heading at ' + i)
        assert.equal(block.level, heading.level, 'block.level vs heading.level at ' + i)
        assert.equal(block.text, heading.text, 'block.text vs heading.text at ' + i)
        assert.ok(block.html.includes('id="' + heading.id + '"'), 'block html lacks id ' + heading.id)
        assert.equal((block.html.match(new RegExp('id="' + heading.id + '"', 'g')) || []).length, 1, 'duplicate id in ' + block.id)
      }
      for (const block of longDoc.blocks) occurrences += (block.html.match(/id="v2-h-\d+"/g) || []).length
      assert.equal(occurrences, 163, 'unexpected heading ids in block html')
      assert.equal(longDoc.headings[0].text, 'Reliable Systems Field Notes')
      assert.ok(longDoc.headings.some(heading => heading.text.includes('\\lambda_i')), 'TeX in headings must stay as raw TeX text')
      assert.ok(longDoc.headings.every(heading => !heading.text.includes('$')), 'heading plain text must not keep $ delimiters')
      return '163 ids v2-h-0..v2-h-162; one id per heading block; TeX heading text preserved'
    })

    check('long-doc.md: 194 math placeholders (20 block + 174 inline) and 40 code placeholders', () => {
      const mathBlocks = longDoc.blocks.filter(block => block.type === 'math')
      const codeBlocks = longDoc.blocks.filter(block => block.type === 'code')
      assert.equal(mathBlocks.length, 20, 'block math count')
      assert.equal(codeBlocks.length, 40, 'code block count')
      let blockPlaceholders = 0
      let inlinePlaceholders = 0
      let texAttrs = 0
      for (const block of longDoc.blocks) {
        blockPlaceholders += (block.html.match(/class="v2-math-block"/g) || []).length
        inlinePlaceholders += (block.html.match(/class="v2-math-inline/g) || []).length
        texAttrs += (block.html.match(/data-v2-tex="/g) || []).length
      }
      assert.equal(blockPlaceholders, 20, 'v2-math-block placeholders')
      assert.equal(inlinePlaceholders, 174, 'v2-math-inline placeholders')
      assert.equal(texAttrs, 194, 'every math placeholder must carry data-v2-tex')
      for (const block of mathBlocks) {
        assert.match(block.html, /^<div class="v2-math-block" data-v2-tex="[^"]+"><\/div>$/, 'unexpected block math markup at ' + block.id)
        assert.ok(block.text.length > 0, 'math block text missing at ' + block.id)
        assert.ok(!block.html.includes('katex'), 'math must not be typeset at parse time (' + block.id + ')')
      }
      for (const block of codeBlocks) {
        assert.match(block.html, /^<pre class="v2-code" data-v2-lang="[^"]*"><code class="v2-code-raw">[\s\S]*<\/code><\/pre>$/, 'unexpected code markup at ' + block.id)
        assert.ok(block.text.length > 0, 'code text missing at ' + block.id)
        assert.ok(!block.html.includes('hljs'), 'code must not be highlighted at parse time (' + block.id + ')')
      }
      const langs = [...new Set(codeBlocks.map(block => block.lang))].sort()
      assert.deepEqual(langs, ['bash', 'javascript', 'json', 'python', 'rust', 'sql', 'typescript'], 'code fence languages')
      return '20 block math + 174 inline math + 40 code placeholders; no eager KaTeX/hljs'
    })

    check('long-doc.md: stats are 58153 words / 0 cjk / 58153 units / 265 minutes', () => {
      assert.deepEqual(statsOf(longDoc), { words: 58153, cjk: 0, units: 58153, minutes: 265 })
      assert.equal(longDoc.stats.units, longDoc.stats.words + longDoc.stats.cjk)
      assert.equal(longDoc.stats.minutes, Math.max(1, Math.ceil(longDoc.stats.cjk / 350 + longDoc.stats.words / 220)))
      return '58153 words, 265 min (= ceil(58153/220))'
    })

    check('long-doc.md: findMatches counts visible text (consensus 1583, the 4198, Raft 10)', () => {
      const consensus = findMatches(longDoc.blocks, 'consensus')
      assert.equal(consensus.length, 1583, 'consensus count')
      assert.equal(findMatches(longDoc.blocks, 'CONSENSUS').length, 1583, 'query must be case-insensitive')
      assert.equal(findMatches(longDoc.blocks, '  consensus  ').length, 1583, 'query must be trimmed')
      assert.equal(findMatches(longDoc.blocks, 'Raft').length, 10, 'Raft count')
      assert.equal(findMatches(longDoc.blocks, 'the').length, 4198, 'the count (literal substring)')
      assert.equal(consensus.length, countLiteral(longDoc.blocks, 'consensus'), 'consensus count vs independent literal scan')
      assert.equal(findMatches(longDoc.blocks, 'the').length, countLiteral(longDoc.blocks, 'the'), 'the count vs independent literal scan')
      let previousBlock = -1
      let previousEnd = -1
      let sawCapital = false
      for (const match of consensus) {
        const block = longDoc.blocks[match.blockIndex]
        assert.ok(block, 'match blockIndex out of range')
        assert.equal(match.text, block.text.slice(match.start, match.end), 'match.text must be the original slice')
        assert.equal(match.text.toLowerCase(), 'consensus', 'match.text must match case-insensitively')
        assert.ok(typeof match.snippet === 'string' && match.snippet.length > 0, 'match.snippet missing')
        if (match.text === 'Consensus') sawCapital = true
        if (match.blockIndex === previousBlock) assert.ok(match.start >= previousEnd, 'matches must be ordered and non-overlapping')
        previousBlock = match.blockIndex
        previousEnd = match.end
      }
      assert.ok(sawCapital, 'match.text must preserve original casing (saw "Consensus")')
      assert.ok(findMatches(longDoc.blocks, 'ReplicaState').some(match => longDoc.blocks[match.blockIndex].type === 'code'), 'code text must be searchable')
      assert.ok(findMatches(longDoc.blocks, '\\Pr[').some(match => longDoc.blocks[match.blockIndex].type === 'math'), 'math TeX must be searchable')
      return '1583 consensus / 4198 the / 10 Raft; independent scan agrees; code+math searchable'
    })

    check('parseDocument caches identical text (same result object)', () => {
      const again = parseDocument(longText)
      assert.equal(again, longDoc, 'parsing identical text should return the cached result')
      return 'same reference on repeat'
    })

    if (smallPath) {
      const smallText = fs.readFileSync(smallPath, 'utf8')
      const smallDoc = parseDocument(smallText)
      check('small-doc.md fixture: frontmatter stripped; 16 blocks, 5 headings, 980 words / 5 min', () => {
        assert.equal(smallDoc.blocks.length, 16, 'block count')
        assert.equal(smallDoc.headings.length, 5, 'heading count')
        const counts = {}
        for (const block of smallDoc.blocks) counts[block.type] = (counts[block.type] || 0) + 1
        assert.deepEqual(counts, { heading: 5, paragraph: 8, code: 1, math: 1, table: 1 }, 'per-type counts')
        assert.equal(smallDoc.blocks[0].type, 'heading')
        assert.equal(smallDoc.blocks[0].text, 'A Short Reading Test')
        assert.ok(!smallDoc.blocks.some(block => block.text.includes('Benchmark Harness') || block.text.includes('title: A Short Reading Test')), 'frontmatter must be stripped from content')
        assert.deepEqual(statsOf(smallDoc), { words: 980, cjk: 0, units: 980, minutes: 5 }, 'small-doc stats')
        assert.equal(smallDoc.headings.map(heading => heading.id).join(','), 'v2-h-0,v2-h-1,v2-h-2,v2-h-3,v2-h-4')
        assert.match(smallDoc.blocks[7].html, /data-v2-lang="javascript"/)
        assert.equal((smallDoc.blocks[9].html.match(/v2-math-block/g) || []).length, 1, 'block math count')
        assert.equal(findMatches(smallDoc.blocks, 'consensus').length, 31, 'small consensus count')
        assert.equal(findMatches(smallDoc.blocks, 'the').length, 64, 'small the count')
        assert.equal(findMatches(smallDoc.blocks, 'the').length, countLiteral(smallDoc.blocks, 'the'), 'small the count vs independent scan')
        return '16 blocks, 5 headings, 980 words, consensus 31'
      })
      check('parseDocument(long-doc) is deterministic after the one-entry cache is evicted', () => {
        const longText2 = fs.readFileSync(longPath, 'utf8')
        const again = parseDocument(longText2)
        assert.equal(JSON.stringify(again), JSON.stringify(longDoc), 're-parsed result differs from first parse')
        return 'deep-equal after re-parse'
      })
    } else {
      skip('small-doc.md fixture assertions', 'bench/fixtures/small-doc.md not found')
    }
  } else {
    skip('fixture-based parser assertions (long-doc.md / small-doc.md)', 'bench/fixtures not found; legacy fixtures also missing')
  }
}

// ---------------------------------------------------------------------------
// Reader + hydration wiring (static)
// ---------------------------------------------------------------------------
section('Reader + hydration wiring (static)')

const readerSrc = stripJsComments(read('src/client/Reader.jsx'))
const uiSrc = stripJsComments(read('src/client/ui.jsx'))
const hydrateSrc = stripJsComments(read('src/client/hydrate.js'))

check('Reader.jsx exports Reader and renders the documented skeleton + block attributes', () => {
  assert.match(readerSrc, /export function Reader\s*\(/)
  assert.match(readerSrc, /export default Reader/)
  for (const marker of ['data-v2-reader', 'v2-hero', 'v2-stats', 'v2-blocks', 'v2-block', 'v2-footer', 'v2-empty', 'v2-progress', 'v2-progress-fill']) {
    assert.ok(readerSrc.includes(marker), 'Reader.jsx missing ' + marker)
  }
  for (const attr of ['data-v2-block-index', 'data-v2-type', 'data-v2-block-id']) {
    assert.ok(readerSrc.includes(attr), 'Reader.jsx missing ' + attr)
  }
  assert.match(readerSrc, /dangerouslySetInnerHTML/)
  assert.match(readerSrc, /const BlockList = React\.memo/)
  assert.match(readerSrc, /getScroller[\s\S]{0,160}data-textpreview-body/)
  return 'skeleton, 3 block data attributes, memoized BlockList, scroller discovery'
})

check('local images resolve from the file resource absolutePath and reparse when metadata arrives', () => {
  assert.match(readerSrc, /props\.useResource\s*\(\s*resourceAddress\s*\)/, 'Reader must read the file resource')
  assert.match(readerSrc, /\.value[\s\S]{0,80}absolutePath/, 'Reader must read absolutePath from the resource value')
  assert.match(readerSrc, /safeParse\s*\(text,\s*imageContext\)/, 'Reader must pass image context into parser')
  assert.match(readerSrc, /previous\.imageBaseUri\s*===\s*imageBaseUri\s*&&\s*previous\.documentPath\s*===\s*documentPath/, 'parse cache must include image context')
  assert.match(readerSrc, /!streaming\s*\|\|\s*!sameDoc\s*\|\|\s*previous\.text\s*===\s*''\s*\|\|\s*previous\.text\s*===\s*text\s*\|\|\s*!sameImages/, 'metadata arrival must commit without streaming debounce')
  return 'useResource -> absolutePath -> imageContext -> safeParse; metadata arrival reparses immediately'
})

check('in-page hash links are delegated to the reader scroller; anchor blocks estimate at zero height', () => {
  assert.match(readerSrc, /if \(type === 'anchor'\) return 0/, 'anchor blocks must estimate at 0px')
  assert.match(cssSource, /\.v2-block\[data-v2-type="anchor"\]\s*\{[^}]*padding-block:\s*0;[^}]*line-height:\s*0;/, 'anchor block must not create a line box/strut')
  assert.match(cssSource, /\.v2-block\[data-v2-type="anchor"\]\s+\.v2-anchor\s*\{[^}]*display:\s*block;/, 'standalone anchor span must become block-level zero-height')
  assert.match(readerSrc, /a\[data-v2-anchor-link\]/, 'Reader must delegate clicks from marked anchor links')
  assert.match(readerSrc, /getAttribute\('data-v2-anchor-link'\)/, 'Reader must read the anchor destination')
  assert.match(readerSrc, /host\.querySelectorAll\('\[id\]'\)/, 'Reader must resolve anchor ids without interpolating selectors')
  assert.match(readerSrc, /jumpToBlock\(block, \{ offset: JUMP_OFFSET, smooth: true, flash: !following \}\)/, 'anchor links must use the shared offset jump')
  assert.match(readerSrc, /if \(!anchorId\)[\s\S]{0,400}?scroller\.scrollTo\(\{ top: 0/, 'bare # links must return to the top')
  assert.match(readerSrc, /if \(following\) flashBlock\(following\)/, 'section anchors should flash the following heading block')
  return 'anchor click delegation -> jumpToBlock; zero-height estimate; bare # -> top'
})

check('all persistent chrome is portalled under document.body and fixed', () => {
  assert.match(readerSrc, /createPortal\s*\(/)
  assert.match(readerSrc, /document\.body/)
  assert.match(uiSrc, /createPortal\s*\(/)
  assert.match(uiSrc, /document\.body/)
  for (const name of ['FloatingDock', 'OutlinePanel', 'SearchPanel', 'SettingsPanel', 'Toast', 'QuoteAction']) {
    assert.match(uiSrc, new RegExp('export function ' + name + '\\s*\\('), 'ui.jsx must export ' + name)
  }
  assert.match(readerSrc, /data-v2-progress/)
  assert.match(uiSrc, /data-v2-dock/)
  assert.match(uiSrc, /data-v2-panel/)
  assert.match(uiSrc, /data-v2-toast/)
  return 'Reader progress + ui.jsx dock/panels/toast -> createPortal(document.body)'
})

check('chrome tokens and pane geometry are scoped per reader instance, never shared via <html>', () => {
  assert.match(readerSrc, /const \[paneBox, setPaneBox\] = useState/, 'Reader must keep its pane box in instance state')
  assert.match(readerSrc, /--v2-pane-left/, 'pane viewport vars must be derived for the instance')
  assert.match(readerSrc, /scopeStyle/, 'Reader must build an instance-scoped style object')
  const progressStart = readerSrc.indexOf('const progressNode =')
  const chromeStart = readerSrc.indexOf('chrome = (', progressStart)
  assert.ok(progressStart !== -1 && chromeStart > progressStart, 'progress portal block not found')
  const progressBlock = readerSrc.slice(progressStart, chromeStart)
  assert.match(progressBlock, /className="v2-progress"/, 'progress portal root missing')
  assert.match(progressBlock, /style=\{scopeStyle\}/, 'progress portal must receive the instance scope')
  assert.match(progressBlock, /data-v2-instance=\{instanceId\}/, 'progress portal must carry the instance id')
  const readerRootStart = readerSrc.indexOf("className={'v2-reader'")
  assert.ok(readerRootStart !== -1, 'reader root not found')
  const readerRootAttrs = readerSrc.slice(readerRootStart, readerSrc.indexOf('>', readerRootStart))
  assert.match(readerRootAttrs, /style=\{scopeStyle\}/, 'reader root must receive the instance scope')
  assert.match(readerRootAttrs, /data-v2-instance=\{instanceId\}/, 'reader root must carry the instance id')
  assert.match(readerSrc, /chromeStyle=\{scopeStyle\}/, 'dock/panels/toast must receive the instance scope')
  assert.match(uiSrc, /chromeStyle = null/, 'ui.jsx components must accept the instance scope')
  for (const name of ['FloatingDock', 'OutlinePanel', 'SearchPanel', 'SettingsPanel', 'Toast']) {
    const body = exportedFunctionBody(uiSrc, name)
    assert.ok(body, 'missing ui.jsx component ' + name)
    assert.match(body, /style=\{chromeStyle\}/, name + ' root must apply chromeStyle')
    assert.match(body, /data-v2-instance=\{instanceId\}/, name + ' root must carry data-v2-instance')
  }
  const htmlWriteOffenders = []
  for (const rel of sourceTextFiles.filter(rel => /\.(jsx?)$/.test(rel))) {
    const code = stripJsComments(read(rel))
    if (/document\.documentElement\.style\b|document\.documentElement\.setAttribute\(\s*['"]style['"]|\bdocStyle\b/.test(code)) htmlWriteOffenders.push(rel)
  }
  assert.deepEqual(htmlWriteOffenders, [], 'client code must not write shared <html> styles: ' + htmlWriteOffenders.join(', '))
  assert.match(readerSrc, /function isPaneVisible\(scroller, knownRect\)/, 'pane visibility helper missing')
  assert.match(readerSrc, /if \(!\(rect\.width > 0 && rect\.height > 0\)\) return false/, 'pane measurement must reject unlaid-out panes')
  assert.match(readerSrc, /style\.visibility === 'hidden'/, 'pane measurement must respect computed visibility')
  assert.match(readerSrc, /scroller\.closest\('\[inert\], \[aria-hidden="true"\]'\)/, 'pane measurement must respect inert/aria-hidden ancestors')
  assert.match(readerSrc, /if \(!\(rect\.right > 0 && rect\.bottom > 0 && rect\.left < viewportWidth && rect\.top < viewportHeight\)\) return false/, 'pane measurement must reject panes moved outside the viewport')
  assert.match(readerSrc, /const visible = isPaneVisible\(scroller, rect\)/, 'pane measurement must use the shared visibility helper')
  assert.match(readerSrc, /const chromeReady = paneBox\.width > 0/, 'chrome must wait for a measurable pane box')
  assert.match(readerSrc, /new ResizeObserver\(trigger\)/, 'pane box must follow scroller resize')
  assert.match(readerSrc, /new IntersectionObserver\(trigger, \{ root: null, threshold: 0 \}\)/, 'pane box must follow intersection/position changes')
  assert.match(readerSrc, /new MutationObserver\(trigger\)/, 'pane box must follow ancestor attribute/visibility changes')
  assert.match(readerSrc, /mutationObserver\.observe\(node, \{[\s\S]{0,400}?attributeFilter: \[[\s\S]{0,300}?data-rightbar-fullscreen[\s\S]{0,100}?\]/, 'ancestor visibility/layout mutations must be observed')
  assert.match(readerSrc, /function isHostOverlayOpen\(\)/, 'host overlay keyboard gate missing')
  assert.match(readerSrc, /return typeof document !== 'undefined'[\s\S]{0,200}?document\.querySelector\('\[aria-modal="true"\], \[role="menu"\][\s\S]{0,200}?#root\[inert\]'\)/, 'host modal/menu gate must cover modals, menus and inert root')
  assert.match(readerSrc, /if \(isHostOverlayOpen\(\)\) return/, 'keyboard handlers must yield to open host overlays')
  assert.match(readerSrc, /if \(!scroller \|\| !isPaneVisible\(scroller\)\) \{[\s\S]{0,160}?return/, 'keyboard handlers must ignore hidden/collapsed panes')
  assert.match(readerSrc, /const mountedReaderInstances = new Map\(\)/, 'active-reader fallback must track real visibility')
  assert.match(readerSrc, /mountedReaderInstances\.set\(instanceId, \(\) => \{/, 'active-reader registry must expose live visibility')
  assert.match(readerSrc, /window\.addEventListener\(['"]resize['"], trigger, \{ passive: true \}\)/, 'pane box must follow window resize')
  assert.match(readerSrc, /const followGeometry = \(\) =>/, 'position-only host transitions need a short follow window')
  assert.match(readerSrc, /followUntil = nowMs\(\) \+ 1500/, 'geometry follow window must be bounded')
  for (const observer of ['resizeObserver', 'intersectionObserver', 'mutationObserver']) {
    assert.match(readerSrc, new RegExp(observer + '\\.disconnect\\(\\)'), observer + ' must be cleaned up')
  }
  assert.match(readerSrc, /cancelAnimationFrame\(followRaf\)/, 'geometry follow rAF must be cleaned up')
  return 'paneBox + theme tokens applied inline to reader/progress + every portal root; no shared html writes; resize + position + visibility tracking guarded'
})

check('multi-reader keyboard shortcuts and focus restore are scoped to the owning instance', () => {
  assert.match(readerSrc, /const instanceId = useId\(\)/, 'Reader must own a stable instance id')
  assert.match(readerSrc, /data-v2-instance=\{instanceId\}/, 'reader/progress roots must carry the instance id')
  assert.match(readerSrc, /instanceId=\{instanceId\}/, 'portalled chrome must carry the instance id')
  assert.match(readerSrc, /isActiveReaderInstance\(instanceId\)/, 'keyboard handlers must check the active instance')
  assert.match(readerSrc, /owner\.getAttribute\(['"]data-v2-instance['"]\) !== instanceId/, 'keyboard handlers must ignore targets owned by another reader')
  const focusStart = readerSrc.indexOf('const closePanelFromKeyboard')
  const focusEnd = readerSrc.indexOf('const updateProgressNow', focusStart)
  assert.ok(focusStart !== -1 && focusEnd > focusStart, 'closePanelFromKeyboard not found')
  const focusBody = readerSrc.slice(focusStart, focusEnd)
  assert.match(focusBody, /data-v2-instance/, 'Escape focus restore must find the button in the same instance')
  assert.ok(!/document\.querySelector\(['"]\.v2-dock-btn/.test(readerSrc), 'focus restore must not use an unscoped document.querySelector')
  assert.match(uiSrc, /data-v2-instance=\{instanceId\}/, 'ui.jsx chrome roots must carry the instance id')
  return 'instance-tagged chrome; active-pane keyboard routing; Escape focus restore confined to the same dock'
})

check('selection quote hands reader text to the host composer via inputActions.insertQuote', () => {
  assert.match(readerSrc, /const inputActions = props && props\.inputActions/, 'Reader must read the session-standard inputActions prop')
  assert.match(readerSrc, /typeof inputActions\.insertQuote === 'function'/, 'quote support must be feature-detected')
  assert.match(readerSrc, /function normalizeSelectionText/, 'selection text normalization missing')
  assert.match(readerSrc, /function readReaderSelection/, 'live selection reader missing')
  assert.match(readerSrc, /function extractSelectionText/, 'per-block selection extraction missing')
  assert.match(readerSrc, /parts\.join\('\\n\\n'\)/, 'multi-block quotes must preserve paragraph breaks')
  assert.match(readerSrc, /blocksEl\.contains\(range\.startContainer\)/, 'selection start must be inside this reader blocks')
  assert.match(readerSrc, /blocksEl\.contains\(range\.endContainer\)/, 'selection end must be inside this reader blocks')
  assert.match(readerSrc, /startEl\.closest\('button, \.v2-copy, \.v2-code-lang'\)/, 'selection starting on code/buttons must be ignored')
  assert.match(readerSrc, /const QUOTE_MATH_SELECTOR = '\.v2-math-inline, \.v2-math-block'/, 'quote selection must locate formula placeholders')
  assert.match(readerSrc, /math\.getAttribute\('data-v2-tex'\)/, 'quoted formulas must read the original TeX attribute')
  assert.match(readerSrc, /normalizeCompatibilityTex\(tex\)/, 'quoted formulas must normalize compatibility shorthands for the host chat')
  assert.match(readerSrc, /math\.textContent = formatQuotedMath\(tex, display\)/, 'cloned math placeholders must be replaced by TeX before Range#toString')
  assert.match(readerSrc, /rangeTextWithQuotedMath\(partRange, block\)/, 'per-block selection must use the math-aware serializer')
  assert.match(readerSrc, /function widenMathBoundary/, 'partial formula selections must widen to the whole placeholder')
  assert.match(readerSrc, /inputActions\.insertQuote\(found\.text\)/, 'quote must call the host insertQuote API')
  assert.match(readerSrc, /showToast\(T\('quote\.failed'\)\)/, 'failed quote insertion must preserve selection and report failure')
  assert.match(readerSrc, /selection\.removeAllRanges\(\)/, 'successful quote must clear the reader selection')
  assert.match(readerSrc, /<QuoteAction[\s\S]{0,600}?anchor=\{quoteAction\.anchor\}/, 'Reader must render QuoteAction for the current selection')
  const quoteBody = exportedFunctionBody(uiSrc, 'QuoteAction')
  assert.ok(quoteBody, 'ui.jsx must export QuoteAction')
  assert.match(quoteBody, /chromeStyle/, 'QuoteAction must consume the instance chrome scope')
  assert.match(quoteBody, /data-v2-instance=\{instanceId\}/, 'QuoteAction must carry the instance id')
  assert.match(quoteBody, /data-v2-quote-action/, 'QuoteAction hook attribute missing')
  assert.match(quoteBody, /event\.preventDefault\(\); event\.stopPropagation\(\)/, 'QuoteAction pointerdown must preserve the selection')
  assert.match(uiSrc, /function placeQuoteAction/, 'quote pill positioning helper missing')
  assert.match(cssSource, /\.v2-quote-action\s*\{[^}]*z-index:\s*var\(--v2-z-quote\)/, 'quote pill z-index must use the host-safe token')
  assert.ok(!/data-composer|execCommand\s*\(\s*['"]insertText/.test(readerSrc + uiSrc), 'quote insertion must not write or emulate input into composer DOM')
  return 'live reader selection -> .v2-quote-action -> inputActions.insertQuote(text); draft/undo/formatting handled by host QuoteNode'
})

check('outline panel renders formula placeholders and hydrates them outside the article observer', () => {
  assert.match(uiSrc, /import \{ hydrateMath \} from '\.\/hydrate\.js'/, 'ui.jsx must import the outline math hydrator')
  assert.match(uiSrc, /hydrateMath\(listRef\.current\)/, 'opening/updating the outline must hydrate its formulas')
  assert.match(uiSrc, /dangerouslySetInnerHTML=\{\{ __html: heading\.html \}\}/, 'outline item must render the parser\'s escaped heading HTML')
  assert.match(uiSrc, /heading\.html \?/, 'outline must keep a plain-text fallback for legacy heading objects')
  assert.match(cssSource, /\.v2-panel-outline \.v2-outline-item \.v2-math-inline\s*\{/, 'portalled outline formulas need panel-local layout CSS')
  assert.match(cssSource, /\.v2-panel-outline \.v2-outline-item \.v2-math-inline \.katex\s*\{/, 'outline KaTeX sizing must match the panel typography')
  return 'headings[].html -> OutlinePanel -> hydrateMath(nav); fixed portal CSS mirrors inline math sizing'
})

check('scroll path is passive scroll -> one rAF -> direct transform; no setState per frame', () => {
  assert.match(readerSrc, /addEventListener\(\s*['"]scroll['"][\s\S]{0,160}?passive\s*:\s*true/, 'scroll listener must be passive')
  assert.match(readerSrc, /requestAnimationFrame\s*\(/)
  assert.match(readerSrc, /style\.transform\s*=\s*['"]scaleX\(/, 'progress must write transform directly')
  const start = readerSrc.indexOf('const updateProgressNow')
  const end = readerSrc.indexOf('const scheduleProgress = useCallback')
  assert.ok(start !== -1 && end > start, 'updateProgressNow/scheduleProgress not found')
  const progressBody = readerSrc.slice(start, end)
  assert.ok(!/set(?:State|Doc|ActiveId|Panel|Query|SearchIndex|FocusSignal|Toast|Settings)\s*\(/.test(progressBody), 'progress updater must not call React setState')
  assert.ok(progressBody.includes('aria-valuenow'), 'progress updater should update aria-valuenow')
  const onScrollLine = (readerSrc.match(/const onScroll = [^\n]+/) || [''])[0]
  assert.ok(onScrollLine.length > 0, 'onScroll definition not found')
  assert.ok(!/set[A-Z]/.test(onScrollLine) && !/updateProgressNow/.test(onScrollLine), 'onScroll must only schedule the rAF')
  return 'passive scroll -> scheduleProgress -> rAF -> fill.style.transform'
})

check('lazy hydration: IntersectionObserver with 600px overscan -> hydrateBlock (idempotent, guarded)', () => {
  assert.match(readerSrc, /HYDRATE_ROOT_MARGIN\s*=\s*['"]600px 0px['"]/)
  assert.match(readerSrc, /new IntersectionObserver\s*\(/)
  assert.match(readerSrc, /rootMargin:\s*HYDRATE_ROOT_MARGIN/)
  assert.match(readerSrc, /root:\s*scroller/)
  assert.match(readerSrc, /hydrateBlock\s*\(/)
  assert.match(readerSrc, /isBlockHydrated\s*\(/)
  assert.match(readerSrc, /unobserve\s*\(/)
  assert.match(readerSrc, /HYDRATE_IDLE_MS\s*=\s*380\b/, 'hydration must wait for 380 ms of scroll idle')
  assert.match(readerSrc, /HYDRATE_BUDGET_MS\s*=\s*5\b/, 'hydration must run in <= 5 ms slices')
  assert.match(readerSrc, /pumpHydration/, 'hydration pump missing')
  assert.match(readerSrc, /queue\.sort\(/, 'hydration queue must be distance-sorted')
  assert.match(readerSrc, /hydrateSortedRef/, 'queue must be re-sorted by live viewport distance when the pump starts')
  assert.match(readerSrc, /item\.heavy/, 'queued blocks must carry a heavy flag')
  assert.match(readerSrc, /heavyDone\s*>=\s*1/, 'at most one math/code-bearing block may hydrate per slice')
  assert.match(readerSrc, /--v2-pane-left/, 'pane viewport vars must be published for fixed chrome')
  assert.match(readerSrc, /lastUserScrollAtRef/, 'hydration idle gating must track user scroll intent, not plain scroll events')
  assert.match(readerSrc, /scroller\.addEventListener\(['"]pointerdown['"]/, 'scrollbar drag (pointerdown) must count as user scroll intent')
  assert.match(hydrateSrc, /export function hydrateBlock\s*\(/)
  assert.match(hydrateSrc, /export function isBlockHydrated\s*\(/)
  assert.match(hydrateSrc, /katex\.render\s*\(/)
  assert.match(hydrateSrc, /highlight\.js\/lib\/core/)
  assert.match(hydrateSrc, /navigator\.clipboard/)
  assert.match(hydrateSrc, /v2-copy/)
  assert.match(hydrateSrc, /is-copied/)
  assert.match(hydrateSrc, /catch\s*\(/, 'hydration must contain errors')
  return 'IO rootMargin 600px 0px; idle 380 ms + <=5 ms slices, one heavy block per slice, queue re-sort; hydrateBlock/isBlockHydrated; KaTeX + highlight.js + copy + catch'
})

await checkAsync('hydrate.js imports in Node and pure guards are safe on non-DOM input', async () => {
  const url = pathToFileURL(path.join(root, 'src/client/hydrate.js')).href + '?check=' + Date.now()
  const hydrateApi = await import(url)
  assert.equal(typeof hydrateApi.hydrateBlock, 'function')
  assert.equal(typeof hydrateApi.isBlockHydrated, 'function')
  assert.equal(typeof hydrateApi.hydrateMath, 'function')
  assert.equal(typeof hydrateApi.normalizeCompatibilityTex, 'function')
  assert.equal(hydrateApi.isBlockHydrated(null), false)
  assert.equal(hydrateApi.isBlockHydrated({}), false)
  assert.equal(hydrateApi.hydrateBlock(null), false)
  assert.equal(hydrateApi.hydrateMath(null), 0)
  assert.equal(hydrateApi.hydrateMath({}), 0)
  assert.equal(hydrateApi.normalizeCompatibilityTex(null), '')
  assert.equal(hydrateApi.normalizeCompatibilityTex('\\heating'), '\\heating')
  return 'hydrateBlock(null) false, isBlockHydrated(null/{}) false, hydrateMath(null/{}) 0, normalizeCompatibilityTex(null) empty'
})

await checkAsync('hydrate math compatibility: mhchem \\ce/\\pu and tolerant repair', async () => {
  const url = pathToFileURL(path.join(root, 'src/client/hydrate.js')).href + '?mathcheck=' + Date.now()
  const hydrateApi = await import(url)
  assert.equal(typeof hydrateApi.repairMathTex, 'function')
  assert.equal(hydrateApi.repairMathTex("[\\mathrm F^-']=0.01"), "[\\mathrm F^{-'}]=0.01")
  assert.equal(hydrateApi.repairMathTex('[\\mathrm{I^-}]_{\\text{PbI_2}}'), '[\\mathrm{I^-}]_{\\text{PbI\\_2}}')
  const katex = (await import('katex')).default
  assert.ok(katex.renderToString('\\ce{H2O + CO2 -> H2CO3}', { throwOnError: true }).length > 1000, 'mhchem ce')
  assert.ok(katex.renderToString('\\pu{123 kJ mol-1}', { throwOnError: true }).length > 500, 'mhchem pu')
  assert.ok(katex.renderToString("\\mathrm F^{-'}", { throwOnError: true }).length > 100)
  const heatSource = '\\mathrm{NH_4NCO \\xrightarrow{\\heat} H_2N\\!-\\!CO\\!-\\!NH_2}'
  const heatNormalized = hydrateApi.normalizeCompatibilityTex(heatSource)
  assert.equal(heatNormalized, '\\mathrm{NH_4NCO \\xrightarrow{\\Delta} H_2N\\!-\\!CO\\!-\\!NH_2}', '\\heat must map to the standard heating symbol \\Delta')
  assert.ok(katex.renderToString(heatNormalized, { throwOnError: true, output: 'html' }).length > 1000, 'heat arrow formula renders after normalization')
  let heatFailed = false
  try { katex.renderToString(heatSource, { throwOnError: true, output: 'html' }) } catch (error) { heatFailed = true }
  assert.ok(heatFailed, 'the raw \\heat shorthand is indeed undefined in KaTeX (regression fixture)')
  return 'mhchem ce/pu registered; prime/text-underscore repairs; \\heat shorthand normalizes to \\Delta'
})

await checkAsync('katex is pinned to 0.18.7, the version that matches the host KaTeX CSS', async () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.devDependencies && pkg.devDependencies.katex, '0.18.7', 'pin devDependencies.katex to 0.18.7 exactly')
  const katex = (await import('katex')).default
  assert.equal(katex.version, '0.18.7', 'installed katex must be 0.18.7')
  const html = katex.renderToString('\\mathrm{MnO_4^-}', { throwOnError: true, output: 'html' })
  assert.ok(html.includes('katex-base') && html.includes('katex-sizing'), '0.18 HTML must use katex-base / katex-sizing (host CSS classes)')
  assert.ok(!html.includes('class="base"') && !html.includes('class="sizing reset-size6'), 'must not emit 0.16 base / sizing classes')
  return 'katex 0.18.7 pinned; HTML uses host CSS katex-base/katex-sizing'
})

check('top toolbar: fixed pane-anchored bar with title, 4 actions and font-size steps', () => {
  assert.match(uiSrc, /data-v2-toolbar/)
  assert.match(uiSrc, /v2-toolbar-title/)
  assert.match(uiSrc, /data-v2-font-step="down"/)
  assert.match(uiSrc, /data-v2-font-step="up"/)
  assert.match(uiSrc, /is-compact/)
  assert.match(uiSrc, /is-narrow/)
  assert.match(readerSrc, /paneWidth=\{paneWidth\}/)
  assert.match(readerSrc, /onFontDown=/)
  assert.match(readerSrc, /onFontUp=/)
  assert.match(readerSrc, /const stepFont = useCallback/)
  assert.match(cssSource, /\.v2-dock\.v2-toolbar\s*\{[^}]*top:\s*var\(--v2-pane-top/)
  assert.match(cssSource, /\.v2-reader\s*\{\s*padding-top:\s*52px/)
  assert.match(cssSource, /\.v2-toolbar\.is-compact/)
  assert.match(cssSource, /\.v2-toolbar\.is-narrow/)
  return '46px fixed pane-top toolbar; title + 4 dock actions + A−/A+; compact/narrow by paneWidth; reader reserves 52px'
})

check('inline math scrollbars are opt-in and measured in one batched rAF pass', () => {
  assert.match(hydrateSrc, /export function refreshMathFit/)
  assert.match(hydrateSrc, /pendingMathFit/)
  assert.match(hydrateSrc, /node\.scrollWidth - node\.clientWidth/)
  assert.match(hydrateSrc, /requestAnimationFrame\(flushMathFit\)/)
  assert.match(hydrateSrc, /measured\.push\(\[node, node\.scrollWidth - node\.clientWidth\]\)/)
  assert.match(readerSrc, /refreshMathFit\(root\)/)
  assert.match(cssSource, /\.v2-reader \.v2-math-inline\s*\{[^}]*overflow-x:\s*visible/)
  assert.match(cssSource, /\.v2-math-inline\.is-wide/)
  return 'default overflow visible; is-wide only when overhang > 6px; batched rAF read/write; refreshed on pane/font/width change'
})

check('per-block height estimates are content-aware and applied inline; window.__V2_BENCH__ telemetry exposed', () => {
  assert.match(readerSrc, /function estimateBlockHeight\s*\(/)
  const estimateStart = readerSrc.indexOf('function estimateBlockHeight')
  const estimateEnd = readerSrc.indexOf('function createTelemetry')
  assert.ok(estimateStart !== -1 && estimateEnd > estimateStart, 'estimateBlockHeight body not found')
  const estimateFn = readerSrc.slice(estimateStart, estimateEnd)
  assert.ok(estimateFn.includes('fontSize') && estimateFn.includes('lineHeight') && estimateFn.includes('column'), 'estimate must use font size, line height and column width')
  assert.ok(estimateFn.includes('block.text'), 'estimate should use block text length')
  assert.ok(estimateFn.includes("'code'") && estimateFn.includes("'table'") && estimateFn.includes("'list'"), 'estimate should be type-aware')
  assert.ok(readerSrc.includes("containIntrinsicSize: 'auto ' + estimate + 'px'"), 'per-block inline contain-intrinsic-size missing')
  assert.ok(readerSrc.includes('<BlockList blocks={blocks} docKey={docKey} hostRef={blocksRef} metrics={estimateMetrics} />'), 'BlockList must receive estimateMetrics')
  assert.match(readerSrc, /const estimateMetrics = useMemo\(/)
  assert.match(readerSrc, /window\.__V2_BENCH__\s*=\s*telemetry/, 'bench telemetry not exposed')
  assert.match(readerSrc, /delete window\.__V2_BENCH__/, 'bench telemetry should be removed on unmount')
  return 'estimateBlockHeight(block, metrics) -> inline containIntrinsicSize; window.__V2_BENCH__ telemetry'
})
check('active outline heading is observer-driven and only commits when the id changes', () => {
  assert.match(readerSrc, /HEADING_ROOT_MARGIN\s*=\s*['"]-8% 0px -82% 0px['"]/)
  assert.match(readerSrc, /setActiveId\s*\(\s*previous\s*=>/)
  assert.match(readerSrc, /previous\s*===\s*best\.id\s*\?\s*previous\s*:\s*best\.id/)
  assert.match(readerSrc, /data-v2-type="heading"/)
  assert.match(readerSrc, /threshold:\s*0/)
  return '-8% 0px -82% 0px band; functional update returns previous unless changed'
})

check('streaming parse: 160 ms trailing debounce, max wait, old blocks kept on reparse', () => {
  assert.match(readerSrc, /STREAM_DEBOUNCE_MS\s*=\s*160\b/)
  assert.match(readerSrc, /STREAM_MAX_WAIT_MS\s*=\s*420\b/)
  assert.match(readerSrc, /previous\.text === text/)
  assert.match(readerSrc, /useLayoutEffect\s*\(/)
  assert.match(readerSrc, /window\.setTimeout\(commit,\s*delay\)/)
  assert.match(readerSrc, /window\.clearTimeout\(timer\)/)
  assert.match(readerSrc, /setDoc\(\{\s*key:\s*docKey,\s*text,\s*\.\.\.parsed\s*\}\)/)
  return '160 ms trailing / 420 ms max wait; parse commits only on timer or settled text'
})

check('search: findMatches over block text, jump + 1.2s flash, Ctrl/Cmd+F, "/" and Esc wired', () => {
  assert.match(readerSrc, /findMatches\s*\(/)
  assert.match(readerSrc, /getBoundingClientRect\s*\(/)
  assert.match(readerSrc, /scrollTo\s*\(\s*\{\s*top:/)
  assert.match(readerSrc, /classList\.add\(['"]v2-flash['"]\)/)
  assert.match(readerSrc, /FLASH_MS\s*=\s*1200\b/)
  assert.match(readerSrc, /JUMP_OFFSET\s*=\s*24\b/)
  assert.match(readerSrc, /\(key === ['"]f['"] \|\| key === ['"]F['"]\)/)
  assert.match(readerSrc, /key === ['"]\/['"]/)
  assert.match(readerSrc, /key === ['"]Escape['"]/)
  assert.match(readerSrc, /event\.ctrlKey \|\| event\.metaKey/)
  assert.match(uiSrc, /event\.key === ['"]Enter['"]/)
  assert.match(uiSrc, /event\.shiftKey/)
  assert.match(uiSrc, /SEARCH_HIT_LIMIT\s*=\s*60\b/)
  return 'findMatches + 24px jump + flash; Ctrl/Cmd+F, /, Esc, Enter/Shift+Enter'
})

check('jumps honor prefers-reduced-motion and persist settings via localStorage', () => {
  assert.match(readerSrc, /prefers-reduced-motion\s*:\s*reduce/)
  assert.match(readerSrc, /window\.matchMedia/)
  assert.match(readerSrc, /behavior\s*=\s*smooth\s*\?\s*['"]smooth['"]\s*:\s*['"]auto['"]/)
  assert.match(readerSrc, /loadSettings/)
  assert.match(readerSrc, /saveSettings\s*\(/)
  assert.match(readerSrc, /buildCssVars\s*\(/)
  assert.match(readerSrc, /data-v2-theme/)
  return 'reduced motion -> behavior auto; settings round-trip + CSS vars scoped to reader and portal roots'
})

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const passed = results.filter(result => result.status === 'pass').length
const failed = results.filter(result => result.status === 'fail')
const skipped = results.filter(result => result.status === 'skip').length
console.log('\n' + '='.repeat(72))
if (failed.length > 0) {
  console.log('FAILED checks (' + failed.length + '):')
  for (const result of failed) console.log('  - [' + result.section + '] ' + result.name + ': ' + String(result.detail).split('\n')[0])
}
console.log('RESULT: ' + passed + ' passed, ' + failed.length + ' failed, ' + skipped + ' skipped')
console.log('='.repeat(72))
process.exitCode = failed.length > 0 ? 1 : 0
