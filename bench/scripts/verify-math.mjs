/** Real DSH math compatibility verification for v2.0.1 (isolated env :59650 / CDP :9350). */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { connect, openDoc, dismissOverlays, ensureWorkspaceFiles, sleep, state } from './bench-lib.mjs'
import { parseDocument } from '../../src/client/parser.js'

const OUT = 'D:/dsh_reading_v2/bench/out/math-verify'
mkdirSync(OUT, { recursive: true })
// Default fixture is synthetic; pass user/private note filenames as args for ad-hoc checks.
const files = process.argv.slice(2).length ? process.argv.slice(2) : ['math-packages.md']
const { cdp, pageErrors } = await connect()
await sleep(1400)
const ev = code => cdp.evaluate(code)
const summary = { at: new Date().toISOString(), files: [], pageErrors }
const sleepMs = ms => sleep(ms)
function countMath (doc) { return doc.blocks.reduce((n, b) => n + ((String(b.html || '').match(/class="v2-math-/g) || []).length), 0) }
function countCode (doc) { return doc.blocks.filter(b => b.type === 'code').length }

for (const file of files) {
  const text = readFileSync('D:/dsh_reading_v2/bench/fixtures/' + file, 'utf8')
  const gt = parseDocument(text)
  const wantMath = countMath(gt)
  const wantCode = countCode(gt)
  await dismissOverlays(cdp).catch(() => {})
  await ensureWorkspaceFiles(cdp, files)
  await dismissOverlays(cdp).catch(() => {})
  let st = await openDoc(cdp, file, { expectHeadings: 1, timeoutMs: 30000 })
  await sleepMs(500)
  const initial = { blocks: st.blocks, headings: st.headings, mathPlaceholders: st.mathPlaceholders, katex: st.katex, codeBlocks: st.codeBlocks, readerNodes: st.readerNodes, docNodes: st.domNodes }
  // Fast traversal queues every intersecting block; stop at the bottom so the idle pump can work.
  const pass = await ev(`(async () => { const sc = document.querySelector('[data-textpreview-body]'); if (!sc) return null; const sleep = ms => new Promise(r => setTimeout(r, ms)); sc.scrollTop = 0; await sleep(120); let steps = 0; for (let i = 0; i < 400; i++) { const max = sc.scrollHeight - sc.clientHeight; const next = Math.min(max, sc.scrollTop + Math.max(300, Math.round(sc.clientHeight * 0.7))); sc.scrollTop = next; steps++; await sleep(70); if (next >= max - 1) break } return { steps, top: Math.round(sc.scrollTop), max: Math.round(sc.scrollHeight - sc.clientHeight) } })()`)
  const snap = () => ev(`(() => { const r = document.querySelector('[data-v2-reader]'); if (!r) return null; const all = r.querySelectorAll('[data-v2-tex]'); const hy = r.querySelectorAll('[data-v2-tex].is-hydrated'); const codes = r.querySelectorAll('pre.v2-code'); const ch = r.querySelectorAll('pre.v2-code[data-v2-code-hydrated]'); const tel = window.__V2_BENCH__ && typeof window.__V2_BENCH__.snapshot === 'function' ? window.__V2_BENCH__.snapshot() : null; return { placeholders: all.length, hydrated: hy.length, fallback: r.querySelectorAll('.v2-math-fallback').length, repaired: r.querySelectorAll('[data-v2-repaired]').length, katex: r.querySelectorAll('.katex').length, katexErrors: r.querySelectorAll('.katex-error').length, codeTotal: codes.length, codeHydrated: ch.length, copyButtons: r.querySelectorAll('.v2-copy').length, hydration: tel && tel.hydration ? { queued: tel.hydration.queued, hydrated: tel.hydration.hydrated, slices: tel.hydration.slices, maxSliceMs: tel.hydration.maxSliceMs } : null } })()`)
  let s = await snap()
  let lastKey = '', stableSince = Date.now()
  const started = Date.now()
  while (Date.now() - started < 45000) {
    await sleepMs(300)
    s = await snap()
    const key = [s && s.hydrated, s && s.codeHydrated, s && s.hydration && s.hydration.hydrated].join('|')
    if (key !== lastKey) { lastKey = key; stableSince = Date.now() }
    if (s && s.placeholders === s.hydrated && s.codeTotal === s.codeHydrated) break
    if (Date.now() - stableSince > 2600) break
  }
  // Drain any queued blocks that never entered the observer band: jump to the first remaining block, then idle.
  for (let round = 0; round < 16; round++) {
    if (!s || (s.placeholders === s.hydrated && s.codeTotal === s.codeHydrated)) break
    const idx = await ev(`(() => { const r = document.querySelector('[data-v2-reader]'); const b = [...r.querySelectorAll('.v2-block')].find(x => x.querySelector('[data-v2-tex]:not(.is-hydrated)') || x.querySelector('pre.v2-code:not([data-v2-code-hydrated])')); if (!b) return null; const sc = document.querySelector('[data-textpreview-body]'); const sr = sc.getBoundingClientRect(); const br = b.getBoundingClientRect(); sc.scrollTop += (br.top - sr.top) - 240; return Number(b.getAttribute('data-v2-block-index')) })()`)
    await sleepMs(950)
    s = await snap()
  }
  const after = s
  const ok = !!after && after.placeholders === wantMath && after.hydrated === wantMath && after.codeTotal === wantCode && after.codeHydrated === wantCode && after.fallback === 0 && after.katexErrors === 0 && after.katex === wantMath
  const rec = { file, ok, wantMath, wantCode, initial, pass, after, wallMs: Date.now() - started }
  summary.files.push(rec)
  console.log((ok ? 'PASS ' : 'FAIL ') + file + ' math ' + (after && after.hydrated) + '/' + wantMath + ' katex ' + (after && after.katex) + ' repaired ' + (after && after.repaired) + ' fallback ' + (after && after.fallback) + ' code ' + (after && after.codeHydrated) + '/' + wantCode + ' hydration ' + JSON.stringify(after && after.hydration))
  // Back to top and screenshot the first screen.
  await ev('(() => { const sc = document.querySelector("[data-textpreview-body]"); if (sc) sc.scrollTop = 0; return true })()')
  await sleepMs(700)
  writeFileSync(OUT + '/' + file.replace(/\.md$/i, '') + '.png', await cdp.screenshot())
}
summary.pageErrors = pageErrors.slice(0, 20)
summary.passed = summary.files.filter(f => f.ok).length
summary.total = summary.files.length
writeFileSync(OUT + '/summary.json', JSON.stringify(summary, null, 2))
console.log('SUMMARY', summary.passed + '/' + summary.total, 'pageWarningsErrors=' + pageErrors.length)
if (pageErrors.length) console.log(JSON.stringify(pageErrors.slice(0, 5)).slice(0, 1200))
process.exit(summary.passed === summary.total ? 0 : 1)
