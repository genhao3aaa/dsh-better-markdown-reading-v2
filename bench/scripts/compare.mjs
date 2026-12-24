// Compare final v2 summary with archived v1 D339/B9B5 live wheel numbers.
import { readFileSync, writeFileSync } from 'node:fs'
const NEW = process.argv[2] || 'D:/dsh_reading_v2/bench/out/final-34624EF8/summary.json'
const OUT = process.argv[3] || 'D:/dsh_reading_v2/bench/out/final-34624EF8/compare-v1.md'
const sum = JSON.parse(readFileSync(NEW, 'utf8'))
const old = JSON.parse(readFileSync('D:/dsh_bas_work/team/wheel-out/live-summary.json', 'utf8'))
const MAP = [
  ['wheel-burst', 'wheel-plain', '5s wheel burst (plain)'],
  ['wheel-rapid', 'wheel-rapid-plain', '5s wheel rapid (plain)'],
  ['wheel-outline-burst', 'wheel-annotated-outline', '5s wheel burst (outline open)'],
  ['wheel-outline-rapid', 'wheel-rapid-annotated-outline', '5s wheel rapid (outline open)'],
]
const ROWS = [
  ['rAF p50 (ms)', ['rafP50', 'median'], 'rafAllP50', 1],
  ['rAF p95 (ms)', ['rafP95', 'median'], 'rafAllP95', 1],
  ['rAF p99 (ms)', ['rafP99', 'median', 'rafP99Min', 'rafP99Max'], 'rafAllP99', 1],
  ['rAF max (ms)', ['rafMax', 'median'], 'rafAllMax', 1],
  ['rAF >50ms intervals', ['rafOver50', 'median'], 'rafAllOver50', 0],
  ['Long tasks count', ['ltCount', 'median'], 'ltCount', 0],
  ['Long task total (ms)', ['ltTotalMs', 'median'], 'ltTotalMs', 0],
  ['Long task max (ms)', ['ltMaxMs', 'median'], 'ltMaxMs', 0],
  ['LoAF count', ['loafCount', 'median'], 'loafCount', 0],
  ['LoAF total (ms)', ['loafTotalMs', 'median'], 'loafTotalMs', 0],
  ['Script time (ms)', ['scriptMs', 'median'], 'scriptMs', 0],
  ['Layout time (ms)', ['layoutMs', 'median'], 'layoutMs', 0],
  ['Style recalc time (ms)', ['styleMs', 'median'], 'styleMs', 0],
  ['Task time (ms)', ['taskMs', 'median'], 'taskMs', 0],
  ['Layout count', ['layouts', 'median'], 'layoutCountMetric', 0],
  ['Style recalc count', ['styles', 'median'], 'styleCountMetric', 0],
]
const L = []
L.push('# v2 vs archived v1 wheel benchmark (same event streams, isolated DSH Web + headless Edge 159)')
L.push('')
L.push('v2 build: lib/client.js ' + sum.meta.plugin.libBytes + ' B sha256 ' + sum.meta.plugin.libSha256)
L.push('')
for (const [n, o, title] of MAP) {
  const a = sum.scenarios[n]; const d = old.builds.current[o]; const b = old.builds.b9b5[o]
  if (!a || a.failed || !a.rafP99) continue
  L.push('## ' + title + '  (v2: ' + n + ' · v1: ' + o + ')')
  L.push('')
  L.push('| Metric | v2 final (median, n=' + a.n + ') | v1 D3395535 (median) | v1 B9B51E31 (median) |')
  L.push('| --- | ---: | ---: | ---: |')
  for (const [label, path, oldKey, digits] of ROWS) {
    const v = a[path[0]]?.[path[1]]
    let vr = ''
    if (v != null) {
      vr = digits ? Number(v).toFixed(1) : String(v)
      if (path.length > 2 && a[path[2]] != null && a[path[3]] != null) vr += ' [' + (digits ? Number(a[path[2]]).toFixed(1) : a[path[2]]) + '–' + (digits ? Number(a[path[3]]).toFixed(1) : a[path[3]]) + ']'
    }
    const rawD = d?.metrics?.[oldKey]; const rawB = b?.metrics?.[oldKey]
    const dv = rawD && typeof rawD === 'object' ? rawD.median : rawD; const bv = rawB && typeof rawB === 'object' ? rawB.median : rawB
    L.push('| ' + label + ' | ' + vr + ' | ' + (dv != null ? (digits ? Number(dv).toFixed(1) : String(dv)) : '—') + ' | ' + (bv != null ? (digits ? Number(bv).toFixed(1) : String(bv)) : '—') + ' |')
  }
  L.push('')
}
L.push('Note: v1 numbers are medians of 3 clean runs from D:/dsh_bas_work/team/wheel-out/live-summary.json (same machine, same fixture, same burst/rapid event streams). v1 included annotations + sticky toolbar/current-section label in the annotated-outline scenarios; v2 has no annotations/label (plain reader with outline panel open), so those two rows are context only. v2 flat "layouts" row is the LayoutCount delta over the 5s window + settle; v2 phase split/summary.md has during vs after details.')
writeFileSync(OUT, L.join('\n'))
console.log(L.join('\n'))
