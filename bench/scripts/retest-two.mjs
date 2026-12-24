// Focused retest of the two verify-final failures (test artifacts, not product bugs):
// (1) small-doc lazy hydration: only blocks 0-4 are within viewport+600px; code block 7 / math block 9 hydrate on scroll.
// (2) copy button with a REAL trusted CDP mouse click (user activation) + granted clipboard permission.
import { writeFileSync } from 'node:fs'
import { connect, dismissOverlays, ensureWorkspaceFiles, openDoc, state, sleep } from './bench-lib.mjs'
const OUT = 'D:/dsh_reading_v2/bench/out/verify-final'
const { cdp, pageErrors } = await connect()
const ev = c => cdp.evaluate(c)
const st = () => state(cdp)
const res = { at: new Date().toISOString(), pageErrors: [], checks: [] }
const check = (name, ok, detail) => { res.checks.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + ' — ' + JSON.stringify(detail).slice(0, 500)) }
try {
  await sleep(1200); await dismissOverlays(cdp); await ensureWorkspaceFiles(cdp)
  // ---- (1) small-doc lazy by design
  await openDoc(cdp, 'small-doc.md', { expectHeadings: 5, timeoutMs: 20000 })
  await sleep(1600)
  const s0 = await st()
  const blocks0 = await ev('(() => { const r = document.querySelector("[data-v2-reader]"); return [...r.querySelectorAll(".v2-block")].map(b => ({ i: Number(b.getAttribute("data-v2-block-index")), type: b.getAttribute("data-v2-type"), hyd: b.hasAttribute("data-v2-hydrated"), katex: b.querySelectorAll(".katex").length, math: b.querySelectorAll(".v2-math-inline,.v2-math-block").length, code: b.querySelectorAll("pre.v2-code").length, codeHyd: b.querySelectorAll("pre.v2-code[data-v2-code-hydrated]").length })) })()')
  const beforeScroll = { katex: s0.katex, codeHighlighted: s0.codeHighlighted, blocks: s0.blocks, hydration: s0.telemetry?.hydration ? { queued: s0.telemetry.hydration.queued, hydrated: s0.telemetry.hydration.hydrated } : null, annotated: blocks0.filter(b => b.hyd || b.katex || b.code || b.math) }
  check('small-doc at top: only near-viewport blocks hydrated (lazy by design; telemetry drained)', s0.katex === 1 && s0.codeHighlighted === 0 && s0.blocks === 16 && blocks0.filter(b => b.hyd).length <= 6, beforeScroll)
  // scroll to code block (index 7) and math block (index 9)
  await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); const b = document.querySelectorAll(".v2-block")[7]; const sr = sc.getBoundingClientRect(), br = b.getBoundingClientRect(); sc.scrollTop += (br.top - sr.top) - 120; await new Promise(r => setTimeout(r, 900)); const b9 = document.querySelectorAll(".v2-block")[9]; const sr2 = sc.getBoundingClientRect(), br2 = b9.getBoundingClientRect(); sc.scrollTop += (br2.top - sr2.top) - 120; await new Promise(r => setTimeout(r, 1100)); return true })()')
  const s1 = await st()
  const blocks1 = await ev('(() => { const r = document.querySelector("[data-v2-reader]"); return [...r.querySelectorAll(".v2-block")].map(b => ({ i: Number(b.getAttribute("data-v2-block-index")), type: b.getAttribute("data-v2-type"), hyd: b.hasAttribute("data-v2-hydrated"), katex: b.querySelectorAll(".katex").length, math: b.querySelectorAll(".v2-math-inline,.v2-math-block").length, code: b.querySelectorAll("pre.v2-code").length, codeHyd: b.querySelectorAll("pre.v2-code[data-v2-code-hydrated]").length, copy: b.querySelectorAll(".v2-copy").length })) })()')
  const afterScroll = { katex: s1.katex, katexErrors: s1.katexErrors, codeHighlighted: s1.codeHighlighted, copyButtons: s1.copyButtons, scrollTop: s1.scroller.top, hydration: s1.telemetry?.hydration ? { queued: s1.telemetry.hydration.queued, hydrated: s1.telemetry.hydration.hydrated } : null, heavy: blocks1.filter(b => b.math || b.code) }
  check('small-doc after scrolling to code+math: 2/2 KaTeX + 1/1 highlighted code + 1 copy button', s1.katex === 2 && s1.katexErrors === 0 && s1.codeHighlighted === 1 && s1.copyButtons === 1, afterScroll)
  writeFileSync(OUT + '/retest-small-doc.png', await cdp.screenshot())
  res.smallDoc = { beforeScroll, afterScroll }
  // ---- (2) copy with real user click on long-doc
  await openDoc(cdp, 'long-doc.md', { expectHeadings: 163, timeoutMs: 30000 })
  await sleep(1200)
  await ev('(() => { const pre = document.querySelector("pre.v2-code"); const b = pre && pre.closest(".v2-block"); const sc = document.querySelector("[data-textpreview-body]"); if (!b || !sc) return false; const sr = sc.getBoundingClientRect(), br = b.getBoundingClientRect(); sc.scrollTop += (br.top - sr.top) - 180; return true })()')
  await sleep(2000)
  await cdp.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: 'http://127.0.0.1:59650' }).catch(() => {})
  const pre = await ev('(() => { const pre = document.querySelector("pre.v2-code"); const btn = pre && pre.querySelector(".v2-copy"); if (!btn) return null; btn.scrollIntoView({ block: "center" }); const r = btn.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), x1: Math.round(r.left), y1: Math.round(r.top), x2: Math.round(r.right), y2: Math.round(r.bottom), ready: pre.hasAttribute("data-v2-code-hydrated"), raw: (pre.querySelector("code")?.textContent || "").length } })()')
  await sleep(300)
  // re-measure rect after scrollIntoView
  const p2 = await ev('(() => { const btn = document.querySelector("pre.v2-code .v2-copy"); const r = btn.getBoundingClientRect(); const e = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), hit: e ? (e.className || e.tagName) : null, hitIsButton: !!(e && e.closest && e.closest(".v2-copy")) } })()')
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p2.x, y: p2.y })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p2.x, y: p2.y, button: 'left', buttons: 1, clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p2.x, y: p2.y, button: 'left', buttons: 0, clickCount: 1 })
  let cls = ''; let clip = ''; const timeline = []
  for (let i = 0; i < 14; i++) {
    await sleep(180)
    const c = await ev('(() => { const b = document.querySelector("pre.v2-code .v2-copy"); return { cls: b ? b.className : null, text: b ? b.innerText : null } })()')
    timeline.push(c.cls)
    if (i === 3) { try { clip = await ev('navigator.clipboard.readText().catch(e => "ERR:" + e.message)') } catch (e) { clip = 'throw:' + e.message } }
    if (c.cls && c.cls.includes('is-copied')) { cls = c.cls; break }
  }
  if (!cls) { try { const c = await ev('document.querySelector("pre.v2-code .v2-copy")?.className || ""'); cls = c } catch (e) {} }
  if (!clip) { try { clip = await ev('navigator.clipboard.readText().catch(e => "ERR:" + e.message)') } catch (e) { clip = 'throw:' + e.message } }
  const clipOk = typeof clip === 'string' && clip.length > 20 && !clip.startsWith('ERR:') && !clip.startsWith('throw:')
  const isCopiedSeen = timeline.some(x => x && String(x).includes('is-copied'))
  res.copy = { pre, hit: p2, timeline, finalClass: cls, clipLen: typeof clip === 'string' ? clip.length : -1, clipStart: String(clip).slice(0, 60) }
  check('copy via real CDP mouse click: is-copied feedback + clipboard contains code', isCopiedSeen && clipOk, res.copy)
  writeFileSync(OUT + '/retest-copy.png', await cdp.screenshot())
  await sleep(800)
  res.pageErrors = pageErrors.slice(0, 8)
  check('no page errors during retest', pageErrors.length === 0, res.pageErrors)
  await ev('(async () => { const sc = document.querySelector("[data-textpreview-body]"); if (sc) sc.scrollTop = 0; await new Promise(r => setTimeout(r, 300)); return true })()')
} catch (e) { res.fatal = String(e.stack || e); console.error('RETEST FATAL ' + (e.stack || e)) } finally {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }).catch(() => {})
  res.finishedAt = new Date().toISOString()
  writeFileSync(OUT + '/retest.json', JSON.stringify(res, null, 1))
  console.log('RETEST ' + res.checks.filter(c => c.ok).length + '/' + res.checks.length + ' passed; pageErrors=' + pageErrors.length)
  cdp.close()
}
