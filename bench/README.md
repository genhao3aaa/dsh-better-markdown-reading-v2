# Better Markdown Reading v2 — isolated benchmark + verification harness

Everything in this folder is benchmark scaffolding for the v2 rewrite. Nothing here is shipped in the plugin bundle.

## Isolated environment (never touches live DSH on :59723)

| Piece | Where / port |
| --- | --- |
| DSH Web (Electron CLI with ELECTRON_RUN_AS_NODE=1) | http://127.0.0.1:59650, \`bench/out/env/dsh-web.stdout.log\` shows the token URL |
| DSH_HOME | \`bench/home\` (cloned from the archived perf template; profile \`perf\`) |
| Plugin in profile | \`bench/home/profiles/perf/node_modules/dsh-better-markdown-reading-v2\` junction → \`D:\\dsh_reading_v2\` |
| Workspace | \`bench/fixtures\` (writable copy of the 436,764 B long-doc fixture, small-doc, stream-seed/doc, manifest) |
| Headless Edge + CDP | http://127.0.0.1:9350, user-data-dir \`bench/edge-profile\`, viewport 1440×900 DPR 1 |

\`setup-env.ps1\` recreates the home/fixtures/junction/profile (plugin id \`dsh-better-markdown-reading-v2\`), \`launch-env.ps1\` starts DSH + Edge (pids in \`bench/out/env/\`), \`stop-env.ps1\` stops only those pids and processes whose command line references \`bench/edge-profile\` or \`bench/home\`.

\`\`\`powershell
powershell -ExecutionPolicy Bypass -File bench\scripts\setup-env.ps1       # idempotent (optional -Reset)
powershell -ExecutionPolicy Bypass -File bench\scripts\launch-env.ps1
powershell -ExecutionPolicy Bypass -File bench\scripts\stop-env.ps1
$node = 'C:\Users\13132\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$env:BENCH_REPS='3'; $env:BENCH_OUT_DIR='D:\dsh_reading_v2\bench\out\final-<sha8>'
& $node bench\scripts\bench-v2.mjs            # 4-6 scenarios × reps, writes summary.json/md + per-rep JSON
$env:VERIFY_OUT_DIR='D:\dsh_reading_v2\bench\out\verify-<sha8>'
& $node bench\scripts\verify-v2.mjs           # functional checks + screenshots; exit 1 on failures
\`\`\`

## Scripts

- \`cdp.mjs\` — dependency-free CDP client (Node 24 global WebSocket).
- \`bench-lib.mjs\` — page probes + Node helpers (dismiss host welcome dialog, activate workspace files pane, open a document, read reader state, metrics deltas, stats).
- \`bench-v2.mjs\` — performance benchmark. Scenarios: \`cold-open\` (Page.reload with long-doc tab restored; in-page rAF probe + Long Tasks/LoAF from document start), \`soft-open\` (close long-doc tab → open small-doc → click long-doc in file tree; no reload), \`wheel-burst\` (36 native \`Input.dispatchMouseEvent mouseWheel\` events, 12 bursts × 3 events 45 ms apart, 360 ms between bursts, alternating ±1200–2600 px, 5 s window), \`wheel-rapid\` (40 events 90 ms apart alternating +1600/−1100 px), plus \`wheel-outline-burst\` / \`wheel-outline-rapid\` with the outline panel open. Event streams are identical to the archived v1 live benchmark.
  - Measures: rAF intervals (all / during-scroll), Long Tasks, LoAF, \`Performance.getMetrics\` deltas (script/layout/style/task/LayoutCount/RecalcStyleCount/Nodes/JSHeapUsedSize), hydration adds (KaTeX/HLJS/copy), progress writes, outline active changes, \`window.__V2_BENCH__\` telemetry, initial/final scrollHeight, reader DOM nodes.
  - Phase split: a metrics snapshot at last dispatch + 45 ms approximates in-scroll work (\`during\`); the rest of the 900 ms settle window is \`after\` (post-stop). Long Task/LoAF/hydration adds are split at \`lastScrollAt + 60 ms\`.
  - \`BENCH_DIAG_CSS\` injects a stylesheet at document start for CSS ablations; \`BENCH_DIAG_NO_HYDRATE=1\` replaces the Reader's 600px IntersectionObserver (hydration) with a no-op for diagnosis.
- \`verify-v2.mjs\` — functional verification in the real UI: counts vs parser ground truth, lazy→full hydration, copy, outline (active/jump/flash/Escape), search (Ctrl+F, typing, 1/N count, Enter, hit click, no-match, \`/\`, Escape), theme cycle, settings sliders/font/reset, persistence across reload, outside-click close, streaming (30 appended chunks → coalesced update, no blank, settle, empty state, recovery), doc switch, narrow 820×900, page errors, screenshots.
- \`smoke.mjs\`, \`explore*.mjs\` — early environment probes (kept for debugging).

## Result folders

- \`out/final-<sha8>/\` — final benchmark: \`summary.md\`, \`summary.json\`, \`*-rep*.json\`, \`screenshots/\`.
- \`out/verify-<sha8>/\` — final functional evidence: \`functional.md\`, \`functional.json\`, \`screenshots/\` (open, hydrated mid-doc, outline, search, settings, dark, sepia, streaming, empty, small-doc, narrow, restored).
- \`out/dev*\` — iteration/ablation evidence referenced in \`team-v2/bench-report.md\` (A/B/C/D/E/F 2×2 ablations, FD vs final build).

## Notes / caveats

- Always start the environment with full access: headless Edge cannot launch under a restricted workspace-write token. The live DSH desktop on :59723 and its profile are never touched.
- DSH restores the open document tabs across reload; \`cold-open\` therefore measures full DSH boot + restored document preview. \`soft-open\` measures a new preview mount without a reload.
- Headless Edge in this environment ticks rAF at roughly 240 Hz (baseline 4.2 ms); a frame interval >16 ms means real jank. Long Task = >50 ms; LoAF = \`long-animation-frame\` entry.
- DOM nodes: reader-only \`readerNodes\` (elements inside \`[data-v2-reader]\`) is the stable comparison number; whole-document \`getElementsByTagName('*').length\` varies with host chat/sidebar async rendering.
- Host behaviour: DSH's own file watcher coalesces rapid appends to stream-doc.md; in the streaming test all 30 chunks (1.65 s of appends) were delivered as one refresh, so the reader's coalescing + no-blank + settle behaviour is verified, not per-chunk debounce latency.
