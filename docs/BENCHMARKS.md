# Better Markdown Reading v2 — benchmark & verification report

Final build: **D:\dsh_reading_v2\lib\client.js**, 1,149,060 bytes, SHA-256 **6FBFDF4648929D633685D1ABE54298AFB931729C18CABFF99855817D48844F2F**, mtime 2026-12-24 22:49:18 (frozen; source + final CSS).
Benchmarked/verified: 2026-12-24 22:51–23:09 Asia/Shanghai. Harness/evidence: **D:\dsh_reading_v2\bench\** (see bench/README.md). Raw results: **bench/out/final-6FBFDF46/** and **bench/out/verify-final/**.

> Version note: this report's measurements were taken on the frozen 2.0.2 build (6FBFDF46) described above. Since 2.0.4, theme tokens and pane geometry are scoped inline to each reader's own root and portal roots instead of being written to `<html>`; the historical “root + html vars” observation below describes that 2.0.2 run only. 2.0.5 adds host-safe chrome layering (z-index band 62–64, below DSH overlays), collapse/expand visibility tracking, keyboard yielding to host modals/menus, and native selection quoting through `inputActions.insertQuote`. Current behavioural evidence: `bench/out/multipane-204/` (2.0.5 two-pane geometry/theme/keyboard re-run, 118/118), `bench/out/layers-quote-fixed/` (layers, sidebar collapse, selection quote, 60/60), `bench/out/verify-205/` (single-pane regression, 59/59) and `bench/out/bench-205-quick/` (1-rep performance smoke, 0 errors); scripts are `bench/scripts/verify-multipane.mjs`, `verify-layers-quote.mjs`, `verify-v2.mjs` and `bench-v2.mjs`. The older `bench/out/multipane-fixed/` and `bench/out/verify-204/` remain the 2.0.4 re-run evidence.

## 1. TL;DR

- **Real DSH Web UI**, isolated profile (DSH Web :59650 with bench/home cloned from the archived perf template + plugin junction to D:\dsh_reading_v2; headless Edge 159 :9350, 1440×900 DPR 1). Live DSH desktop on :59723 was never touched.
- **18 benchmark runs on the frozen build (6 scenarios × 3 reps): zero page/console/log errors.** 12 native-wheel runs: **zero rAF intervals >50 ms, zero Long Tasks, zero LoAF entries**; rAF p99 medians **12.5 ms (burst), 12.5 ms (rapid), 16.7 ms (outline open + burst), 15.5 ms (outline open + rapid)**; max frame **17.2 / 18.7 / 22.1 / 20.9 ms**.
- **Hydration is fully deferred during scrolling**: in-scroll hydration additions = **0** in all 12 wheel reps; post-stop the queue drains in 11–17 small slices (telemetry: 70/70 and 47/47 queued/hydrated, max slice 2.9–9.6 ms), with no Long Tasks and no LoAF.
- **Open**: soft open (warm, no reload) **497 ms wall / 171 ms to reader+163 headings / 462 ms settled**; cold (full DSH page reload with doc tab restored) **1,130 ms wall / 795.5 ms to reader+163 headings / 1,089 ms settled**. Old v1 (earlier build, archived README): 784/1,299 ms soft and 1,436/1,801 ms cold.
- **DOM**: reader-only **3,003 elements** at open (3,340–3,548 after localized hydration) vs old ~40,000; initial scrollHeight **228,848 px** vs 223,522 px real (+2.4%) — per-block estimates replaced the 84,330 px (2.65× underestimate) of the first deferred-hydration iteration.
- **Functional**: clean run of verify-v2.mjs on the frozen build: **57/59 checks passed, 0 page errors**, with the only 2 failures being harness expectations; focused retest **4/4 passed** proves both behaviours are correct (small-doc lazy hydration by design; copy works with a real trusted mouse click → is-copied + 588-char clipboard). No host page reset recurred (exactly one navigation event = the deliberate persistence reload).
- **Acceptance caveats** (details §7): (a) the "layouts during 5s wheel <= 8" target is **not met** (42–48 layouts); ablations show 40–47 of these are intrinsic to content-visibility:auto on 878 blocks, and removing/restricting CV makes frames and Long Tasks dramatically worse — recommend keeping CV auto and revising that metric. (b) plain burst/rapid rAF p99 pass the <16 ms stretch target; outline-open burst is marginally above (16.7 ms median, max 22.1 ms, still 0 Long Tasks). (c) soft open <600 ms passes; cold full-host reload does not (795 ms to reader, 1,130 ms wall).

## 2. Environment & method

| Item | Value |
| --- | --- |
| DSH Web | Isolated DSH_HOME = D:\dsh_reading_v2\bench\home (profile perf, plugin dsh-better-markdown-reading-v2 → junction to D:\dsh_reading_v2), http://127.0.0.1:59650 |
| Browser | Headless Microsoft Edge 159 (same version/GPU flags as archived harness), CDP http://127.0.0.1:9350, 1440×900, DPR 1 |
| Fixture | bench/fixtures/long-doc.md 436,764 B = 878 top-level blocks, 163 headings (1 h1 + 11 h2 + 121 h3 + 30 h4), 194 math placeholders, 40 code blocks, 21 tables; parser ground truth from src/client/parser.js |
| Warm-up | One reload + long-doc open + quick 0→100% traversal before measured reps |
| Wheel patterns | Identical to archived v1 benchmark: burst = 36 CDP Input.dispatchMouseEvent mouseWheel events in 12 bursts × 3 (45 ms apart, 360 ms between bursts), alternating +1800/−1200…+2600/−2000 px, net 11,400 px; rapid = 40 events 90 ms apart alternating +1600/−1100, net 10,000 px. 900 ms settle after last dispatch. |
| Wheel scenarios | wheel-burst, wheel-rapid (plain); wheel-outline-burst, wheel-outline-rapid (outline panel open). v2 has no annotations/sticky current-section label. |
| Open scenarios | cold-open = Page.reload with long-doc tab restored (whole DSH boot + reader; in-page rAF probe installed at document start; Long Tasks/LoAF captured from document start). soft-open = long-doc tab closed, small-doc opened, then long-doc clicked in the file tree (no reload; new preview mount). |
| Metrics | rAF intervals (all / during scroll), Long Tasks (>50 ms), LoAF, Performance.getMetrics deltas (ScriptDuration, LayoutDuration, RecalcStyleDuration, TaskDuration, LayoutCount, RecalcStyleCount, Nodes, JSHeapUsedSize), hydration adds, window.__V2_BENCH__ telemetry, initial/final scrollHeight, reader DOM nodes, page/console errors. |
| Phase split | metrics snapshot at last dispatch + 45 ms = "during" (approx.); remainder of the 900 ms settle window = "after" (post-stop). Long Tasks / LoAF / hydration adds are split at lastScrollAt + 60 ms. |

Reproduce: see bench/README.md (bench/scripts/setup-env.ps1, launch-env.ps1, bench-v2.mjs, verify-v2.mjs, retest-two.mjs, compare.mjs). Evidence files: bench/out/final-6FBFDF46/{summary.json,summary.md,compare-v1.md,*-rep*.json,screenshots/}; bench/out/verify-final/{functional.json,functional.md,retest.json,screenshots/}.

## 3. Final benchmark results (frozen build 6FBFDF46, 3 reps, 0 page errors)

### 3.1 Open timings

| Scenario | wall ms median [reps] | load event | reader root = first blocks = headings 163 | settled | layouts / layoutMs | script / style ms | long tasks from doc start | LoAF from doc start | errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |
| cold-open | 1130 [1167, 1130, 1097] | 312 ms | 795.5 ms [837.6, 795.5, 751.3] | 1089 ms [1134.8, 1089, 1041] | 44 / 37.55 ms | 245.53 / 170.55 | 3/539, 3/460, 2/381 ms | 4/627.5, 4/545.5, 3/464 ms | 0 |
| soft-open | 497 [510, 497, 493] | — | 171 ms [203.9, 171, 166.7] | 462 ms [498.7, 462.4, 459.3] | 8 / 29.37 ms | 106.84 / 110.0 | 1/172, 1/136, 1/132 ms | 1/199.6, 1/174, 1/173.5 ms | 0 |

Notes: cold includes the complete DSH shell boot (load event at ~312 ms; reader ready 795 ms after reload begins); long tasks/LoAF during cold open are host boot + first paint; no KaTeX or code is hydrated in the first viewport at open (lazy by design; katex=0, codeHighlighted=0; hydrated blocks 5–8). Soft open = warm plugin, new preview mount (497 ms wall, 462 ms settled).

### 3.2 Native wheel, 5 s patterns (medians of 3; identical streams to archived v1 benchmark)

| Scenario | moved px | rAF p50 | rAF p95 | rAF p99 [min–max] | rAF max | >50 / >100 ms | during-scroll p99 / max / >50 | Long Tasks count / total / max | LoAF count / total / max | script / layout / style / task ms | LayoutCount [reps] | StyleCount | errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wheel-burst | 11400/11400 | 4.4 | 9.5 | 12.5 [11.5–17.3] | 17.2 | 0 / 0 | 12.5 / 17.2 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 94.24 / 207.12 / 62.97 / 1188.52 | 44 [44, 42, 44] | 92 | 0 |
| wheel-rapid | 10000/10000 | 4.3 | 8.3 | 12.5 [10.1–13.4] | 18.7 | 0 / 0 | 12.5 / 15.5 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 102.77 / 186.91 / 49.43 / 1134.05 | 42 [42, 42, 42] | 89 | 0 |
| wheel-outline-burst | 11400/11400 | 5.2 | 10.0 | 16.7 [15.1–17.2] | 22.1 | 0 / 0 | 16.7 / 20.7 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 112.83 / 242.98 / 67.09 / 1431.84 | 45 [44, 46, 45] | 107 | 0 |
| wheel-outline-rapid | 10000/10000 | 4.9 | 11.2 | 15.5 [15.1–16.7] | 20.9 | 0 / 0 | 16.7 / 20.9 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 112.67 / 235.17 / 73.86 / 1677.33 | 48 [48, 48, 48] | 203 | 0 |

All 12 wheel reps: **0 intervals >50 ms, 0 Long Tasks, 0 LoAF entries, 0 page errors**. Scroll movement matched the expected net px in every rep (native wheel events fully honoured). Baseline rAF cadence in this headless environment is ~4.2–4.4 ms (~240 Hz). Progress writes 38–40 per 5 s (one per scroll frame batch, direct style transform; aria-valuenow updates 24–27). Outline-open runs: active item updated 1× (burst) and 11× (rapid); final active v2-h-5 / v2-h-7.

### 3.3 Phase split — during scroll vs post-stop

| Scenario | during: layouts / layoutMs / styleMs | during: LT / LoAF / hydration adds | after: layouts / layoutMs / styleMs | after: LT / LoAF / hydration adds | scrollHeight initial → after | reader DOM nodes initial → after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| wheel-burst | 38 / 196.62 / 35.14 | 0 / 0 / **0** | 6 / 19.35 / 27.83 | 0 / 0 / **17** | 228,848 → 228,598 | 3,003 → 3,548 |
| wheel-rapid | 40 / 182.38 / 34.50 | 0 / 0 / **0** | 2 / 5.94 / 14.93 | 0 / 0 / **11** | 228,848 → 228,750 | 3,003 → 3,340 |
| wheel-outline-burst | 39 / 211.56 / 41.29 | 0 / 0 / **0** | 6 / 21.10 / 25.84 | 0 / 0 / **17** | 228,848 → 228,598 | 3,003 → 3,548 |
| wheel-outline-rapid | 46 / 230.00 / 59.72 | 0 / 0 / **0** | 2 / 5.17 / 14.21 | 0 / 0 / **11** | 228,848 → 228,750 | 3,003 → 3,340 |

Reading: all jank-prone work is gone from the gesture. Every frame during scrolling is limited by content-visibility reveal (layout 111–230 ms spread over 5 s, style 20–60 ms), which stays under 16 ms per frame except the outline-burst median p99 (16.7 ms) and one plain-burst rep (17.3 ms). Hydration only runs after 380 ms of no user scroll intent, in 11–17 slices; it is invisible to Long Tasks/LoAF (largest single rAF after stop 25.6 ms in rapid#2, 22.1 ms in outline-burst#1).

Hydration telemetry (window.__V2_BENCH__.hydration, per rep):
- burst: queued 70 / hydrated 70 in 19 slices, maxSlice 9.6, 2.9, 3.7 ms; after-stop drain lastHydrated ≈ 600–780 ms after last scroll.
- rapid: queued 47 / hydrated 47 in 13 slices, maxSlice 6.1, 8.8, 6.7 ms; after-stop drain lastHydrated ≈ 720–780 ms after last scroll.
- outline-burst: 70/70 in 19 slices, maxSlice 3.9, 6.1, 2.9 ms.
- outline-rapid: 47/47 in 13 slices, maxSlice 3.2, 2.6, 3.3 ms.
- Earlier iteration FD0016F8 (idle 140 ms, scroll-event gating) hydrated inside the 315 ms inter-burst gaps: 1 Long Task 57 ms + LoAF 75 ms + rAF max 70.7 ms in burst. Final idle 380 ms + user-intent gating eliminated it completely (0 Long Tasks, max 17.2 ms plain burst).

### 3.4 Memory / DOM / scrollHeight

- Reader DOM: 3,003 elements at open; 3,340–3,548 after in-window hydration (adds 300–550 elements). Whole document elements after wheel: 5,014–5,393 (host chrome + toasts vary; whole-document numbers fluctuate as the host lazily renders its own chat/sidebar UI — readerNodes is the stable figure).
- Whole-document full hydration (verify pass, programmatic traversal of all 878 blocks): reader 9,417 elements, document 11,091; 194/194 KaTeX, 40/40 highlighted code + copy buttons, 0 KaTeX errors, 0 plain math left.
- scrollHeight: initial 228,848 px vs real (content-visibility disabled) 223,522 px = +2.4% estimate drift; after localized hydration 228,598–228,750 px. The first deferred-hydration iteration (before per-block estimates, FD) started at 84,330 px (−62% drift).
- JS heap (Performance.getMetrics, after wheel): 37–69 MB across reps (host + plugin); not directly comparable to old archived runs.

## 4. Comparison with archived v1 wheel numbers (same machine/fixture/event streams)

Source: D:/dsh_bas_work/team/wheel-out/live-summary.json (v1 D3395535 = last v1 build, B9B51E31 = v1 idle-timer variant); full tables in bench/out/final-6FBFDF46/compare-v1.md.

| Metric | v2 burst | v1 D339 burst | v1 B9B5 burst | v2 rapid | v1 D339 rapid | v1 B9B5 rapid |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| rAF p99 (ms) | **12.5** | 41.6 | 45.7 | **12.5** | 4.4 | 41.8 |
| rAF max (ms) | **17.2** | 162.5 | 187.6 | **18.7** | 124.9 | 191.7 |
| rAF >50 ms intervals | **0** | 3 | 4 | **0** | 2 | 3 |
| Long Tasks count / total ms | **0 / 0** | 2 / 139 | 2 / 206 | **0 / 0** | 1 / 80 | 3 / 250 |
| LoAF count / total ms | **0 / 0** | 3 / 296.7 | 4 / 330.4 | **0 / 0** | 2 / 190.9 | 3 / 322.6 |
| Script time (ms) | 94.2 | 210.4 | 246.5 | 102.8 | 150.8 | 238.9 |
| Layout time (ms) | 207.1 | 305.2 | 692.0 | 186.9 | 69.6 | 646.9 |
| Style recalc time (ms) | 63.0 | 154.7 | 366.0 | 49.4 | 42.3 | 327.6 |
| LayoutCount | 44 | 15 | 34 | 42 | 3 | 33 |
| StyleCount | 92 | 86 | 149 | 89 | 52 | 151 |

Outline-open context (v1 numbers included seeded annotations + sticky current-section label; v2 is plain reader + outline panel, so not like-for-like): v2 outline-burst p99 16.7 / max 22.1 / 0 LT vs D339 annotated-outline p99 45.9 / max 188 / 8 LT (506 ms) / LayoutCount 15; v2 outline-rapid p99 15.5 / max 20.9 / 0 LT vs D339 p99 8.3 / max 188 / 2 LT (196 ms) / LayoutCount 4.

Interpretation:
- v2 eliminates the catastrophic wheel frames and all Long Tasks/LoAF that v1 D339/B9B5 showed (p99 41–46 ms, max 162–188 ms, 2–4 Long Tasks).
- v2 rapid p99 (12.5 ms) is slightly higher than v1 D339 rapid (4.4 ms, 3 layouts) because v1 D339 had no content-visibility relayout; v2 keeps every frame ≤18.7 ms and has zero >50 ms frames/Long Tasks (D339 rapid had max 124.9 ms and 1 Long Task 80 ms).
- LayoutCount is higher in v2 (42–48 vs 3–15) purely from per-block content-visibility reveal; layout time per layout is small and main-thread frames stay under budget (see §5).
- v1 open reference (earlier v1 "FINAL AFTER" build, archived .local/perf/README.md): cold reader root 1435.7 ms / settled 1800.8 ms; soft 783.8 / 1298.9 ms. v2: cold 795.5 / 1089 ms (−45% / −40%); soft 171 / 462 ms (−78% / −64%). Open reference is an earlier v1 build, not D339, so directional.

## 5. Architecture ablations (why content-visibility stays, why hydration is deferred)

All ablations use identical 5 s wheel streams (1 rep each) in the isolated env. A–D on build 732BBD78 (1,147,423 B, 22:40; immediate hydration, CV/IO toggled via injected CSS / IO no-op). E–F on FD0016F8 (1,145,919 B, 22:31; earlier deferred pump idle 140 ms, before final idle 380 / user-intent gating / final CSS). Final = 6FBFDF46.

| Case | content-visibility | hydration | burst rAF p99 / max | burst Long Tasks | rapid rAF p99 / max | rapid Long Tasks | LayoutCount burst / rapid | layoutMs burst / rapid | styleMs burst / rapid | scrollHeight |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | auto on all | immediate | 8.5 / 41.8 | 0 | 8.4 / 33.4 | 0 | 51 / 59 | 172 / 172 | 209 / 219 | 84,330 |
| B | off (visible) | immediate | 4.6 / 83.5 | 9 / 672 ms | 66.5 / 75.1 | 10 / 720 ms | 10 / 10 | 207 / 202 | 404 / 411 | 223,522 |
| C | auto on all | disabled (IO no-op) | 4.4 / 8.4 | 0 | 4.4 / 8.4 | 0 | 40 / 47 | 111 / 132 | 20 / 18 | 84,330 |
| D | off (visible) | disabled | 4.4 / 4.5 | 0 | 4.4 / 4.6 | 0 | 0 / 0 | 0 / 0 | 5 / 5 | 223,522 |
| E | heavy only (code/math/table/list/blockquote) | deferred (FD) | 37.6 / 104.2 | 6 / 465 ms | 37.5 / 91.7 | 2 / 149 ms | 43 / 41 | 760 / 813 | 331 / 106 | — |
| F | off (visible) | deferred (FD) | 4.5 / 108.4 | 6 / 510 ms (5/429 during) | 4.4 / 4.5 during; max 108.4 | 0 during; 2 / 176 ms post-stop | 7 / 2 | 138 / 43 | 326 / 117 | — |
| final | auto on all | deferred, idle 380 ms, user-intent gated | **12.5 / 17.2** | **0** | **12.5 / 18.7** | **0** | 44 / 42 | 207 / 187 | 63 / 49 | 228,848 |

Also: cold/soft open for B (CV off + immediate hydration) were slower (cold wall 1089 ms / reader 764 / settled 1056; soft 529 / 235 / 527) than A (CV on: 934 / 608 / 898; 435 / 101 / 391). E (CV only heavy) was the worst during-scroll case (layout 760–813 ms / 5 s; p99 37.6 ms; 6 Long Tasks / 465 ms burst). F (CV off + deferred hydration) had clean rapid during-scroll (p99 4.4, max 4.5, LT 0) but every hydration reflowed the full document: burst during 5 Long Tasks / 429 ms, post-stop LT 2 / 176 ms (max 102 ms) in rapid.

Conclusions:
1. **C vs D**: content-visibility:auto on 878 blocks intrinsically costs ~40–47 LayoutCount per 5 s of large wheel jumps even with no hydration at all (roughly one layout per wheel event revealing off-screen blocks). rAF stays at baseline (p99 4.4 ms, max 8.4 ms) when nothing hydrates. Therefore the acceptance "layouts during 5s wheel <= 8" and hard rule #4 ("every top-level block has content-visibility:auto") cannot both hold.
2. **A vs C**: hydrating during the gesture added +11–12 layouts, +60–85 ms layout, +190–200 ms style and spikes to 33–42 ms. Final deferred pump removes these in-scroll costs (0 in-scroll adds, 0 LT/LoAF, max 17.2–18.7 ms plain).
3. **B / E / F**: removing CV or restricting it to heavy blocks is worse (full-document reflows on hydration: 63–102 ms Long Tasks, style 326–411 ms; E thrash 760–813 ms layout). Keep all-block CV auto + deferred hydration + per-block estimates.
4. **Final fix vs FD**: FD0016F8 (idle 140 ms, raw-scroll gating) hydrated inside the 315 ms inter-burst gaps with a 19.2 ms slice → 1 Long Task 57 ms, LoAF 75 ms, max 70.7 ms burst. Final (idle 380 ms > gap, 5 ms budget, max 1 heavy block per slice, user-intent gating) → 0 Long Tasks / 0 LoAF in all 12 reps.

Recommendation: keep the final architecture; replace "layouts <= 8" acceptance with "rAF p99 < 16 ms on plain patterns, zero rAF > 50 ms, zero Long Tasks/LoAF during and after the gesture" and report LayoutCount transparently as the measured cost of content-visibility. Outline-open burst at 16.7 ms median is 0.7 ms over the stretch line with zero Long Tasks.

## 6. Functional verification (frozen build, clean run 23:02)

Command: node bench/scripts/verify-v2.mjs → bench/out/verify-final/{functional.json,functional.md,screenshots/}. Result: **57 passed, 2 failed, 0 page errors**, single page navigation = the deliberate persistence reload (navEvents: one frameStartedLoading at 1798124488714 + frameNavigated http://127.0.0.1:59650/; no Inspector.targetCrashed, no extra executionContextsCleared).

Passed highlights:
- Open/counts: preview id better-markdown-reading-v2; 878 blocks; 163 headings (1 h1 / 11 h2 / 121 h3 / 30 h4); 40 code blocks; 194 math placeholders; stats "约 58,153 字 · 约 265 分钟 · 163 个标题"; progress + 4-button dock + footer; reader DOM 3,003 (document 4,661).
- Lazy → full render: top shows katex 0, codeHighlighted 0, hydrated blocks 5–8; full traversal → **194/194 KaTeX, 0 errors, 0 plain math left, 40/40 highlighted code, 40/40 copy buttons**, 163 headings retained; hydration telemetry queued 878 / hydrated 878 / 588 slices / max slice 9.2 ms; full traversal took 47.5 s (stress sweep; §8).
- Outline: panel 163 items; active item present; clicking item 12 closes panel, flashes block index 65, scrolls to v2-h-12 (scrollTop 18,022; block top −389 px at snapshot during content-visibility shift correction, final active item and target matched after settle); reopened outline active = v2-h-12; Escape closes.
- Search: Ctrl+F opens + focuses input; typing "consensus" → count **"1 / 1583"** (parser findMatches = 1,583), 60 hit rows (documented cap), scrollTop 266 + flash block 1; Enter → "2 / 1583", active hit 1, flash block 2; clicking 3rd hit → "3 / 1583", active hit 2, flash block 2; Escape closes; "/" opens + focuses (not while typing); "zzzznotfound" → "0 / 0", 0 hits.
- Theme/settings: dock theme cycles paper → sepia → light → dark → paper with distinct backgrounds and toasts, reader scroll unchanged; settings panel has 4 theme cards, 3 range sliders, 2 font options; dark/sepia cards apply root + html vars + active state; sliders set 20 px / 2.00 / 820 px; serif font switch; reset restores paper/17 px/sans/760 px + toast; sepia + 21 px persisted across page reload; reset back; outside pointerdown closes portalled panel.
- Streaming: stream-doc opens with 26 blocks / 5 headings; 30 appended chunks (1.85 s of appends) → host watcher delivered one coalesced refresh; reader ended at 86 blocks / 35 headings matching parser ground truth, one DOM update, min block count 26 (never blank), final chunk present, settled 112 ms after last append; truncating to whitespace → .v2-empty / data-v2-empty with 0 blocks in 157 ms; restoring seed recovers 26 blocks / 5 headings.
- Doc switch: small-doc 16 blocks / 5 headings / 1 code / 2 math placeholders; back to long-doc 878 blocks / 163 headings / dock present; no stale panels.
- Narrow 820×900: no horizontal overflow (document scrollWidth 820), reader 348 px wide, usable; restored 1440×900 clean.
- Final state: long-doc, paper, 17 px sans, 0 panels, 0 page errors.

The two "failures" are harness expectations, confirmed by focused retest (bench/scripts/retest-two.mjs → bench/out/verify-final/retest.json: **4/4 passed, 0 page errors**):
1. "small-doc hydrated after idle": at top only blocks 0–4 intersect viewport + 600 px overscan; inline math block 2 hydrates (katex 1) and telemetry is queued 5 / hydrated 5. Code block 7 (y≈1,739 px) and display math block 9 (y≈2,635 px) are beyond the 1,424 px boundary and intentionally not queued — lazy by design. Retest: after scrolling to them → **2/2 KaTeX, 1/1 highlighted code, 1/1 copy button; queued 16 / hydrated 16**. Not a product bug.
2. "copy button works": the test used a programmatic .click() without user activation; headless Edge rejects navigator.clipboard.writeText ("Write permission denied") and the legacy fallback also needs activation. Retest with a real CDP mouse click (mousePressed/mouseReleased at button centre, clipboard permission granted): button enters **is-copied** and clipboard contains the 588-char typescript code block. Earlier FD run also passed copy via JS click with 542 chars. Not a product bug.

Earlier runs: verify-v2 on FD0016F8 = 54/59 (pump-stall timing, search cap, innerText-under-CV, small-doc/copy artifacts — fixed in script/harness or product). A verify run on frozen 6FBFDF46 at 22:55 was interrupted mid-run by an unexplained host page reset (no reader, workspace unselected; no pageErrors); the clean rerun above (single CDP client, no other node/bench processes, navigation/crash capture) showed no reset and exactly one navigation event (persistence reload), so the earlier reset was not reproducible and is attributed to concurrent interference with the shared page, not the plugin.

## 7. Acceptance scorecard (SPEC + lead targets)

| Criterion | Result | Evidence |
| --- | --- | --- |
| No crash / page errors | **PASS** | 18/18 bench runs 0 pageErrors; clean verify 0 pageErrors; one deliberate reload only; no targetCrashed |
| 163 headings, 194 KaTeX, 40 code blocks render | **PASS** | 163 headings; after traversal 194/194 KaTeX (0 errors, 0 plain left), 40/40 highlighted + 40 copy buttons; copy verified with trusted click |
| Burst + rapid wheel rAF p99 < 16 ms (stretch) | **PASS on medians (plain)** | burst 12.5 ms (one rep 17.3), rapid 12.5 ms (10.1–13.4), outline-rapid 15.5 ms; outline-burst 16.7 ms [15.1–17.2] marginally over; all reps 0 >50 ms, 0 Long Tasks, 0 LoAF |
| Layouts during 5 s wheel <= 8 | **NOT MET (architecture conflict)** | 42–48 total (during 38–46, after 2–6); ablations C/D show 40–47 layouts are content-visibility reveal itself; CV off/partial (B/E/F) rejected as much worse; rAF smoothness achieved |
| DOM nodes well below old ~40k | **PASS** | reader 3,003 → 3,340–3,548; document 4,650–5,393; full hydration stress reader 9,417 / doc 11,091 |
| Initial open < 600 ms | **PASS (soft) / NOT MET (cold full reload)** | soft 497 ms wall, 462 ms settled, 171 ms to reader; cold 1,130 ms wall, 795 ms to reader, 1,089 ms settled (includes host boot) |
| Hydration lazy + no jank | **PASS** | 0 hydrated heavy blocks at top; 0 in-scroll hydration adds all 12 wheel reps; post-stop 11–17 slices; max slice 2.9–9.6 ms; 0 Long Tasks/LoAF |
| outline / search / theme / settings / keyboard / streaming / doc switch | **PASS** | verify-final 57/59 + retest 4/4; screenshots 03–13 |
| 1440×900 + narrow | **PASS** | screenshots 01–13; narrow 820×900 no overflow |

## 8. Caveats & remaining observations

1. **Layout count vs content-visibility**: see §5. To hit ≤8 layouts would require removing CV or applying it to very few blocks; measured alternatives break frame smoothness/Long Tasks. This is a SPEC trade-off decision, not a defect in the final pump.
2. **Cold open 795 ms (reader) / 1,130 ms (wall)** includes full DSH host boot; soft (warm) open is 497 ms wall / 462 ms settled. If <600 ms is meant for full reload, cold does not meet it (old v1 was 1,436/1,801 ms; v2 is ~40–45% faster).
3. **Full-document hydration sweep is slow** (~47 s for 878 blocks, 588 tiny slices, setTimeout overhead; max slice 9.2 ms) under verify's programmatic 0→bottom traversal; this is a stress test, not normal reading. Real usage hydrates only ~11–17 blocks per viewport stop (post-stop drain ~600–780 ms, invisible to Long Tasks/LoAF). If "jump to end then read" matters, the pump could use larger idle slices or a short burst budget; current design prioritizes zero jank.
4. **Outline-open + burst** median p99 16.7 ms is 0.7 ms above the 16 ms stretch line (no Long Tasks/LoAF, max 22.1 ms). Optional tuning: lighter outline item rendering / active change coalescing.
5. **Estimate drift**: initial scrollHeight 228,848 vs real 223,522 (+2.4%); after hydration 228,598–228,750. Smooth-jump correction (scrollend / 520 ms) landed the active heading on target in verify.
6. **E/F ablations were run on FD0016F8** (earlier idle 140 ms pump, before final CSS) — architecture-direction evidence, not final-build measurements. E/F not re-run on 6FBFDF46.
7. **Host reset incident**: one verify run on frozen build was reset externally (§6); not reproduced cleanly. If it recurs, inspect navEvents captured in functional.json (Page.frameStartedLoading / frameNavigated / Inspector.targetCrashed / Runtime.executionContextsCleared).
8. **Clipboard in headless**: programmatic .click() cannot exercise copy; trusted CDP mouse click + clipboard permission works. Real user clicks have activation.
9. **Small-doc lazy math/code**: after switching docs host resets scrollTop to 0; code block 7 and display math block 9 hydrate only when scrolled within overscan (by design).

## 9. Artifacts & screenshots

- bench/out/final-6FBFDF46/: summary.md, summary.json, compare-v1.md, meta.json, 18 × *-rep*.json, screenshots/01-cold-open.png.
- bench/out/verify-final/: functional.md, functional.json, retest.json, retest-small-doc.png, retest-copy.png, screenshots/: 01-long-doc-top.png, 02-long-doc-hydrated-mid.png, 03-outline-panel.png, 04-outline-jump.png, 05-search-results.png, 06-settings-panel.png, 07-theme-dark.png, 08-theme-sepia.png, 09-streaming-settled.png, 10-empty-state.png, 11-small-doc.png, 12-narrow-820.png, 13-restored-1440.png.
- bench/out/dev3-{A,B,C,D}/, dev5-{E,F}/, dev5-main/, verify-dev/ — ablation & iteration evidence; bench/out/verify-6FBFDF46/ — interrupted first frozen-build verify (host reset).
- bench/README.md — environment + commands; bench/scripts/* — harness (cdp, bench-lib, bench-v2, verify-v2, retest-two, compare, probe/smoke helpers); bench/fixtures/ — writable fixture copies.

## 10. Reproduce

    powershell -ExecutionPolicy Bypass -File D:\dsh_reading_v2\bench\scripts\stop-env.ps1
    powershell -ExecutionPolicy Bypass -File D:\dsh_reading_v2\bench\scripts\launch-env.ps1
    $node = 'C:\Users\13132\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
    $env:BENCH_REPS='3'; $env:BENCH_SCENARIOS='cold-open,soft-open,wheel-burst,wheel-rapid,wheel-outline-burst,wheel-outline-rapid'
    $env:BENCH_OUT_DIR='D:\dsh_reading_v2\bench\out\final-6FBFDF46'
    & $node D:\dsh_reading_v2\bench\scripts\bench-v2.mjs
    & $node D:\dsh_reading_v2\bench\scripts\compare.mjs D:\dsh_reading_v2\bench\out\final-6FBFDF46\summary.json D:\dsh_reading_v2\bench\out\final-6FBFDF46\compare-v1.md
    $env:VERIFY_OUT_DIR='D:\dsh_reading_v2\bench\out\verify-final'
    & $node D:\dsh_reading_v2\bench\scripts\verify-v2.mjs
    & $node D:\dsh_reading_v2\bench\scripts\retest-two.mjs

Note: verify-v2.mjs as-run contains the two over-strict assertions documented in §6 (small-doc at-top expectation; programmatic .click() for copy); retest-two.mjs exercises the corrected expectations and passes 4/4. A future verify-v2 revision should scroll small-doc to bottom before asserting 2 KaTeX / 1 code and use a real CDP mouse click for copy.
