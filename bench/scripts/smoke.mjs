import { writeFileSync } from 'node:fs'
import { connect, dismissOverlays, ensureWorkspaceFiles, openDoc, state, sleep, BENCH_ROOT } from './bench-lib.mjs'
const { cdp, pageErrors } = await connect()
try {
  await sleep(1800)
  await dismissOverlays(cdp)
  const files = await ensureWorkspaceFiles(cdp)
  console.log('files', files, 'state-before', JSON.stringify((await state(cdp)).tabs))
  const st = await openDoc(cdp, 'long-doc.md', { expectHeadings: 163, timeoutMs: 30000 })
  console.log('OPENED', JSON.stringify({ reader: st.reader, visible: st.visible, preview: st.preview, title: st.title, blocks: st.blocks, headings: st.headings, h1: st.h1, h2: st.h2, h3: st.h3, h4: st.h4, katex: st.katex, katexErrors: st.katexErrors, mathPlaceholders: st.mathPlaceholders, mathPlain: st.mathPlain, codeBlocks: st.codeBlocks, codeHighlighted: st.codeHighlighted, copyButtons: st.copyButtons, tables: st.tables, stats: st.stats, domNodes: st.domNodes, scroller: st.scroller, progress: st.progress, dock: st.dock, rootVars: st.rootVars, theme: st.theme, waitMs: st.waitMs, tabs: st.tabs }, null, 1))
  writeFileSync(BENCH_ROOT + '/out/smoke-long-doc.png', await cdp.screenshot())
  console.log('ERRORS', JSON.stringify(pageErrors.slice(0, 10), null, 1))
} catch (e) { console.error('SMOKE FAIL', e.stack || e); console.log('ERRORS', JSON.stringify(pageErrors.slice(0, 10), null, 1)); process.exitCode = 1 } finally { cdp.close() }
