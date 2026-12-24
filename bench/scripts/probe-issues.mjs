import { writeFileSync } from 'node:fs'
import { connect, dismissOverlays, ensureWorkspaceFiles, openDoc, state, sleep, docMatches } from './bench-lib.mjs'
const { cdp, pageErrors } = await connect()
const ev = c => cdp.evaluate(c)
const st = () => state(cdp)
try {
  await dismissOverlays(cdp)
  await ensureWorkspaceFiles(cdp)
  // 1) copy probe on long-doc
  await openDoc(cdp, 'long-doc.md', { expectHeadings: 163, timeoutMs: 30000 }); await sleep(800)
  await ev('(() => { const pre = document.querySelector("pre.v2-code"); const b = pre && pre.closest(".v2-block"); const sc = document.querySelector("[data-textpreview-body]"); if (!b || !sc) return false; const sr = sc.getBoundingClientRect(); const br = b.getBoundingClientRect(); sc.scrollTop += (br.top - sr.top) - 160; return true })()')
  await sleep(900)
  const before = await ev('(() => { const pre = document.querySelector("pre.v2-code"); const btn = pre && pre.querySelector(".v2-copy"); return { preHyd: pre?.hasAttribute("data-v2-code-hydrated"), hasBtn: !!btn, btnClass: btn?.className, active: document.activeElement?.tagName + "." + String(document.activeElement?.className || "").slice(0, 40), visibility: document.visibilityState, hasFocus: document.hasFocus(), clipboard: !!navigator.clipboard, secure: isSecureContext } })()')
  await ev('navigator.clipboard.writeText("probe-clip-1").then(() => { window.__clipProbe = "ok" }).catch(e => { window.__clipProbe = "err:" + e.message }); true')
  await sleep(500)
  const clipDirect = await ev('window.__clipProbe')
  const clicked = await ev('(() => { const btn = document.querySelector("pre.v2-code .v2-copy"); if (!btn) return false; btn.click(); return true })()')
  const samples = []
  for (let i = 0; i < 10; i++) { await sleep(150); samples.push(await ev('(() => { const b = document.querySelector("pre.v2-code .v2-copy"); return { t: performance.now().toFixed(0), cls: b?.className, toast: document.querySelector(".v2-toast")?.innerText || null } })()')) }
  let clip = ''; try { clip = await ev('navigator.clipboard.readText().catch(e => "ERR:" + e.message)') } catch (e) { clip = 'throw:' + e.message }
  console.log('COPY', JSON.stringify({ before, clipDirect, clicked, clip: String(clip).slice(0, 80), samples: samples.map(s => s.cls).join(' | ') }))
  // 2) small-doc hydration probe
  await openDoc(cdp, 'small-doc.md', { expectHeadings: 5, timeoutMs: 20000 }); await sleep(300)
  for (let i = 0; i < 12; i++) {
    await sleep(500)
    const s = await st()
    const detail = await ev('(() => { const r = document.querySelector("[data-v2-reader]"); if (!r) return null; return { blocks: [...r.querySelectorAll(".v2-block")].map(b => ({ i: b.getAttribute("data-v2-block-index"), type: b.getAttribute("data-v2-type"), hyd: b.hasAttribute("data-v2-hydrated"), katex: b.querySelectorAll(".katex").length, math: b.querySelectorAll(".v2-math-inline,.v2-math-block").length, code: b.querySelectorAll("pre.v2-code").length, codeHyd: b.querySelectorAll("pre.v2-code[data-v2-code-hydrated]").length, copy: b.querySelectorAll(".v2-copy").length })) } })()')
    console.log('SMALL t=' + ((i + 1) * 500), JSON.stringify({ katex: s.katex, codeHi: s.codeHighlighted, codeBlocks: s.codeBlocks, mathPh: s.mathPlaceholders, hydrated: s.hydratedBlocks, attr: s.hydratedAttr, tel: s.telemetry?.hydration ? { q: s.telemetry.hydration.queued, h: s.telemetry.hydration.hydrated, slices: s.telemetry.hydration.slices, idle: s.telemetry.hydration.idleMs, firstQ: s.telemetry.hydration.firstQueuedAt, lastH: s.telemetry.hydration.lastHydratedAt } : null, detail: (detail || []).filter(b => b.math || b.code || b.type === "code" || b.type === "math") }))
  }
  writeFileSync('D:/dsh_reading_v2/bench/out/probe-small.png', await cdp.screenshot())
  console.log('ERR', JSON.stringify(pageErrors.slice(0, 5)))
} catch (e) { console.error('PROBE FAIL', e.stack || e) } finally { cdp.close() }
