# Benchmarks, performance and development

How to measure the package, what it measured, and how to work on it. The package README covers how to use it.

## Benchmarks

```bash
pnpm run bench                                                 # every group; appends to benchmarks/out/<runner-class>.json
pnpm exec tsx benchmarks/run.ts upload roundtrip layout-exact  # selected groups; --no-save, --runs N, --allow-software
pnpm exec tsx benchmarks/layout-run.ts --nodes 100000 --edges 1000000   # the end-to-end layout driver (exit 1 on a bad result)
pnpm exec tsx benchmarks/layout-progress.ts --nodes 100000 --time-step 5   # spring-electrical community purity per 100 iterations (counted, any adapter)
pnpm run gpu:report > gpu-report.json                          # the adapter report with a 10 s nvidia-smi sample
pnpm run bench:compare                                         # the last out session vs benchmarks/results/<runner-class>.json (1.35x and 2.5 ms over the pinned best fails)
pnpm run bench:append benchmarks/out/<class>.json benchmarks/results/<class>.json   # append the last out session to a baseline (refuses software / incomplete / duplicate sessions)
```

The runner class is `<vendor>-<architecture>-driver<major>` (`scripts/runner-class.js`; `GRAPHTY_RUNNER_CLASS` overrides it,
which the GPU lane sets to `gpu-linux-t4`). Software adapters never time anything: `pnpm run bench` prints
`software adapter: nothing timed` on lavapipe unless `--allow-software` is given, and a software session is never a
baseline. The checked-in baselines under `benchmarks/results/` are written by the owner on the dev box (the RTX 4070 SUPER,
runner class `nvidia-lovelace-driver580` -- Dawn spells the architecture `lovelace`) and, for the GPU lane, from the
lane's own artifact; `bench:compare` skips when the card was not quiet during the report's sample. Groups: `upload` (T-1),
`roundtrip` (T-2, T-3), `layout-exact` (T-4 and the Node side of T-5: `step(1)` on the exact ladder 1k / 4k / 8k / 16k /
32k / 65k and at 10k, two rows per rung -- the wall time of one iteration with its readback, and the GPU time per iteration
the profiler reports; every rung starts with an untimed clock warm-up burst, because NVIDIA's power management leaves the
SM clock at its idle 210 MHz under sparse sub-millisecond dispatches and the kernels then measure 4-15x slower),
`pagerank` (T-8), `wcc` (T-9), `layout-fr` (T-14: `step(1)` of `createFruchtermanReingold` and `createSpringElectrical`
at 10k and at 100k with `repulsion: "exact"`, the same two rows per model and rung as `layout-exact`, tagged `fr` /
`se`), `layout-grid` (T-6 and T-7: `step(1)` of the grid tier on the grid ladder 32k / 65k / 100k / 262k / 1M in 2D
and in 3D, the same two rows per rung tagged `grid` with the dimension, plus the `fa2-attraction` pass of the 1M 2D
iteration from the profiler, and the exact ladder's 1k / 4k / 8k / 16k rungs in 2D for the crossover re-check),
`attraction-scale` (no target: the `fa2-attraction` pass across a working-set ladder, the G4-F16 diagnostic) and `bfs`
(T-10: `breadthFirstSearch` direction-optimizing and top-down from node 0 of the undirected RMAT tiers 100k / 1M and
1M / 10M, `sssp` on the same tiers with random weights in [0.1, 10), and `breadthFirstSearch` from a corner of the
1000 x 1000 grid, all wall end to end including the upload). A baseline session must carry every group:
`pnpm run bench:append` refuses one that does not. The Chromium numbers of T-5 (10k on the exact tier, 100k on the grid tier) come from the
`bench`-tagged browser test (`GRAPHTY_BROWSER_GPU=nvidia node scripts/run-browser-project.js`), which appends its
session through the Vitest commands bridge. `exactMaxNodes` is re-fixed from the ladder by the rule of plan section 7.8
(the largest rung under 4 ms per iteration and not slower than the grid tier at the same n -- the `layout-grid` 2D rows,
which the group also records at the exact ladder's 1k / 4k / 8k / 16k rungs so the clause has a row at every rung --
rounded down to a power of two; `benchmarks/layout-exact.bench.ts` `exactMaxNodesFromLadder`); `calibrateLayout(ctx)`
measures the same crossover on a consumer's own device.

## Performance

The targets are the T-table of plan section 10.4, kept in `benchmarks/results/targets.json` with one entry per
benchmark row. They bind the reference card, the Tesla T4 of the GPU lane: on that class `bench:compare` fails the lane
when a row misses its target, unless the row is one of the class's known misses, which carry the reason and the
decision record beside the target. Every other runner class reports met or missed and does not gate. The two tables
below are generated from that file and the checked-in results (`pnpm run bench:readme`, which a node test checks), so
they are never edited by hand. A missed target is re-fixed by a recorded owner decision in `docs/decisions/G<n>.md`,
never relaxed silently.

### The dev box (nvidia-lovelace-driver580)

<!-- targets-table:nvidia-lovelace-driver580 -->

Generated by `pnpm run bench:readme` from `benchmarks/results/targets.json`. Each figure is the best median the row has recorded, the baseline `bench:compare` pins: Node rows across the 12 session(s) of `benchmarks/results/nvidia-lovelace-driver580.json`, Chromium rows across the 3 of `benchmarks/results/nvidia-lovelace-driver0.json`.

| Id   | What                                                                                                                                                                   | Target     | Measured   | Status   |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------- | -------- |
| T-1  | Upload of the 100k / 1M weighted hot prefix (16.4 MB), Node                                                                                                            | <= 10 ms   | 5.538 ms   | met      |
| T-1  | Upload of the 1M / 10M weighted hot prefix (164 MB), Node                                                                                                              | <= 100 ms  | 74.110 ms  | met      |
| T-2  | `degree` + 400 KB readback at 100k (core resident), Node                                                                                                               | <= 2 ms    | 0.256 ms   | met      |
| T-3  | Empty submit + 4-byte `readU32` round trip, Dawn in Node                                                                                                               | <= 0.1 ms  | 0.037 ms   | met      |
| T-3  | Empty submit + 4-byte `readU32` round trip, Chromium (the <= 0.1 ms target is Dawn's)                                                                                  | recorded   | 0.170 ms   | recorded |
| T-4  | ForceAtlas2 exact tier, GPU time per iteration (profiler) at 10k                                                                                                       | <= 1 ms    | 0.586 ms   | met      |
| T-4  | ForceAtlas2 exact tier, GPU time per iteration (profiler) at 16k                                                                                                       | <= 2 ms    | 1.049 ms   | met      |
| T-5  | ForceAtlas2 per-frame cost, `step(1)` + the 12n readback at 10k, Chromium                                                                                              | <= 6 ms    | 2.400 ms   | met      |
| T-5  | ForceAtlas2 per-frame cost, `step(1)` + the 12n readback at 10k, Node                                                                                                  | recorded   | 0.713 ms   | recorded |
| T-5  | ForceAtlas2 per-frame cost, `step(1)` + the 12n readback at 100k on the grid tier, Chromium                                                                            | <= 12 ms   | 3.700 ms   | met      |
| T-5  | ForceAtlas2 per-frame cost, `step(1)` + the 12n readback at 100k on the grid tier, Node                                                                                | recorded   | 1.769 ms   | recorded |
| T-6  | ForceAtlas2 grid tier, GPU time per iteration (profiler) at 100k 2D                                                                                                    | <= 10 ms   | 0.553 ms   | met      |
| T-6  | ForceAtlas2 grid tier, GPU time per iteration (profiler) at 1M 2D                                                                                                      | <= 100 ms  | 5.303 ms   | met      |
| T-6  | ForceAtlas2 grid tier, GPU time per iteration (profiler) at 100k 3D                                                                                                    | <= 20 ms   | 1.279 ms   | met      |
| T-7  | Attraction gather (the `fa2-attraction` pass of the grid tier), GPU time per iteration (profiler) at 1M / 10M                                                          | <= 15 ms   | 1.475 ms   | met      |
| T-8  | PageRank, 100 iterations, wall end to end including the upload, at 100k / 1M                                                                                           | <= 150 ms  | 17.204 ms  | met      |
| T-8  | PageRank, 100 iterations, wall end to end including the upload, at 1M / 10M                                                                                            | <= 1500 ms | 197.154 ms | met      |
| T-9  | Weakly connected components (Afforest), wall end to end including the upload and the label readback, at 1M / 10M (the upload is T-1)                                   | recorded   | 138.425 ms | recorded |
| T-9  | Weakly connected components (Afforest), core resident, including the label readback, at 1M / 10M                                                                       | <= 100 ms  | 83.615 ms  | met      |
| T-9  | Weakly connected components (Afforest), wall end to end including the upload and the label readback, at 100k / 1M                                                      | recorded   | 12.613 ms  | recorded |
| T-9  | Weakly connected components (Afforest), core resident, including the label readback, at 100k / 1M                                                                      | recorded   | 72.029 ms  | recorded |
| T-14 | Fruchterman-Reingold exact tier, GPU time per iteration (profiler) at 10k                                                                                              | recorded   | 0.566 ms   | recorded |
| T-14 | Fruchterman-Reingold exact tier, GPU time per iteration (profiler) at 100k (`repulsion: "exact"`)                                                                      | recorded   | 16.322 ms  | recorded |
| T-14 | Spring-electrical preset, GPU time per iteration (profiler) at 10k                                                                                                     | recorded   | 0.648 ms   | recorded |
| T-14 | Spring-electrical preset, GPU time per iteration (profiler) at 100k (`repulsion: "exact"`)                                                                             | recorded   | 18.154 ms  | recorded |
| T-10 | BFS direction-optimizing (`breadthFirstSearch`), wall end to end including the upload, from node 0 of the undirected RMAT at 1M / 10M (a contract on the dev box only) | <= 100 ms  | 84.989 ms  | met      |
| T-10 | BFS top-down, the same traversal at 1M / 10M                                                                                                                           | recorded   | 81.261 ms  | recorded |
| T-10 | BFS direction-optimizing, the same traversal at 100k / 1M                                                                                                              | recorded   | 12.837 ms  | recorded |
| T-10 | BFS on the 1000 x 1000 grid from a corner (1,999 levels), wall including the upload (a contract on the dev box only)                                                   | <= 1500 ms | 369.673 ms | met      |
| T-10 | `sssp` (the near-far queue), wall end to end including the upload, random f32 weights in [0.1, 10), at 1M / 10M                                                        | recorded   | 256.320 ms | recorded |
| T-10 | `sssp`, the same run at 100k / 1M                                                                                                                                      | recorded   | 47.421 ms  | recorded |

<!-- /targets-table:nvidia-lovelace-driver580 -->

Why the misses miss. The 1M / 10M upload is the open owner decision of `docs/decisions/G1.md` section 7. The
empty-submit round trip in Node meets its target at the working clock, but a session that measures it right after the
`upload` group reads about 0.15-0.18 ms, because the group's CPU-heavy setup lets the SM clock fall to its idle state
(finding G3-F2 of `docs/decisions/G3.md` section 10). T-9 times WCC with the core already resident (issue #469): the
upload is T-1's row, so the end-to-end cost is T-1 + T-9, and the end-to-end WCC rows are recorded beside it. The `pagerank` rows run all
100 iterations (`tolerance: 0`), so every row times the same hundred pulls whatever the input's convergence. The Chromium round trip (T-3, issue
#278) is what every interactive frame of a browser layout pays; its figure is the mean of batches of 20 round trips,
because Chromium quantizes `performance.now()` to 100 us, and it was measured on 2026-09-27 at a load average near 70,
so it is an upper bound.

The three T-10 rows are the `bfs` group of session 2026-09-25T10:19:11.536Z (the file's last session, the current
baseline; `webgpu` 0.4.0, driver 580.173.02, load average 1.7-2.1, medians of 5). Both T-10 targets are MISSED on the
reference card, by 2.4x and 3.8x, and the cost is not in the kernels: a traversal costs about 2.85 ms per LEVEL
whatever the level's size or the submit cadence (the 200 x 200 grid, 399 levels, at 32, 8 and 1 levels per submit
alike) plus about 80 ms per CALL (a karate BFS, 34 nodes and 3 levels, takes 90 ms), and with Dawn's `skip_validation`
toggle the same karate call takes 3.0 ms and the 399-level grid 27 ms. About 97 % of the wall time is Dawn's own
validation of `dispatchWorkgroupsIndirect`, which the frontier design pays nine times a level; the baseline records
the default runtime because that is what a consumer gets, and the toggle is unsafe. The decision -- re-fix T-10 to
the class, fold the per-level indirect dispatches, or dispatch directly where the host already knows a count -- is
recorded in `docs/decisions/G8.md`.

That decision was taken on 2026-09-25, before the merge: every level kernel is now a DIRECT grid-stride dispatch
gated by a path word the device-side selector writes, and no traversal driver dispatches indirectly
(`design/decisions/2026-09-25-frontier-kernels-dispatch-directly.md`; the measurement of Dawn's per-indirect-dispatch
cost, about 0.4 ms each in Node and Chromium alike, is `design/webgpu/dawn-indirect-dispatch-validation-cost.md`).
Re-measured on the same card with `--no-save --runs 3` at load average about 20 (so an upper bound, and not appended
to the baseline): a 34-node BFS 7.2 ms (from 89.3 with the core resident), the grid row 427 ms (MET), the 1M / 10M
auto row 156.6 ms and the top-down row 88.6 ms. The auto row now misses only because the direction-optimizing
choice itself is slower than top-down on that graph, which the validation cost had hidden (G8-F21).

That miss was not the direction choice either (G8-F21, closed by issue #391). The 156.6 against 88.6 ms gap was the
card clocking down to P5 and then ramping back up: the benchmark runs the auto row first, so whichever row runs
first carries the ramp, and alternating the two directions end to end reads the same 75 ms from the third iteration
on. The upload cannot explain it, being paid by both rows alike. The real defect the issue uncovered was Beamer's m_f
measured one level stale -- `frontierDegreeSum` is the degree of the frontier the PREVIOUS level expanded, which is
0 after a bottom-up level -- so the switch into bottom-up was missed at the level holding 13.6M of the 21M arcs. The
`bfs-next-degree` kernel now sums the out-degree of the frontier about to be expanded (counters word 25) and the
boundary compares that. With the core resident on the card the 1M / 10M auto traversal went from 37.8 to 31.4 ms
and 100k / 1M from 10.3 to 8.8 ms; the three bottom-up levels of the 1M / 10M run read 649,743 arcs in total. At
100k / 1M the direction-optimizing traversal still loses to plain top-down on this card, 9.55 against 9.34 ms
resident, which is a smaller loss than the 10.87 against 9.91 ms it read before the fix, and still a loss. The
new kernel is dispatched on every level, so a high-diameter traversal pays its fixed cost per level: the grid
traversal resident on the card went 339 -> 421 ms with the full-width grid `planGridStride(n, wg)` gives it and
back to 356 ms with the grid capped at 128 workgroups (`NEXT_DEGREE_MAX_GROUPS`), which is still enough to sum n
out-degrees by grid stride; neither R-MAT row moved. The
rows in the table (`--no-save --runs 3`, not appended to the baseline; both samples on 2026-09-25, one minute
apart): at load average 7.3 the 1M / 10M auto row is 89.2 ms against 95.0 ms top-down, the 100k / 1M row 14.9
against 14.7 ms, the grid row 542 ms and `sssp` 275.5 ms (48.3 ms); at load average 10.5 the same auto row read
134.7 ms and top-down 99.0 ms. The two samples ran the same code on the same card, so the 100 ms target is met or
missed by the upload and the clock state the row starts in, not by the traversal.

The exact curve (the `layout-exact` group: 2D, E = 10n, seeded G(n, m), one simulation per rung; ms / iteration from the profiler):

| n     | ms / iteration | step(1) wall (ms) | pairs / s |
| ----- | -------------- | ----------------- | --------- |
| 1024  | 0.087          | 0.224             | 1.20e+10  |
| 4096  | 0.255          | 0.381             | 6.58e+10  |
| 8192  | 0.478          | 0.612             | 1.40e+11  |
| 10000 | 0.586          | 0.726             | 1.71e+11  |
| 16384 | 1.053          | 1.207             | 2.55e+11  |
| 32768 | 2.561          | 2.757             | 4.19e+11  |
| 65536 | 8.402          | 8.705             | 5.11e+11  |

The end-to-end run of `benchmarks/layout-run.ts --nodes 100000 --edges 1000000` (the exact tier at 100k, 100
iterations, batches of 8) takes 18.971 ms per iteration on the same card, uploads and readbacks included (16.975 ms of
GPU time per iteration in the last batch).

### The CI lane (gpu-linux-t4)

The first run of the GPU lane (`gpu.yml`, graphty-monorepo run 35316416067, 2026-09-18) on a machine.dev T4 -- one Tesla
T4 (16 GB), 4 vCPU of a Xeon Platinum 8259CL, driver 580.126.20 -- wrote this baseline; `scripts/bench-compare.js` fails
a later run of the lane whose median AND minimum both exceed 1.35x the best figures this file has ever held, by at
least 2.5 ms, or whose row misses a target that is not one of the known misses listed under the table. The T-table
targets were set on the dev box; the T4 meets T-4, T-5, T-6 and T-8 and misses T-1 (both uploads), T-2, T-3, T-7 (the
1M attraction pass of the grid tier, 18.165 ms against 15 ms), which is the class difference of a datacenter card behind a cloud vCPU (host-side copies and submit
latency), not a regression: the exact tier's `ms / iteration` is 1.7x the RTX 4070 SUPER's at 10k and 3.0x at 65k, and
the grid tier's is 2.8x at 100k 2D and 5.7x at 1M 2D while the attraction pass alone is 12.2x.

<!-- targets-table:gpu-linux-t4 -->

Generated by `pnpm run bench:readme` from `benchmarks/results/targets.json`. Each figure is the best median the row has recorded, the baseline `bench:compare` pins: Node rows across the 5 session(s) of `benchmarks/results/gpu-linux-t4.json`, Chromium rows across the 2 of `benchmarks/results/nvidia-turing-driver0.json`.

| Id   | What                                                                                                                                                                   | Target     | Measured         | Status         |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------------- | -------------- |
| T-1  | Upload of the 100k / 1M weighted hot prefix (16.4 MB), Node                                                                                                            | <= 10 ms   | 14.338 ms        | missed (known) |
| T-1  | Upload of the 1M / 10M weighted hot prefix (164 MB), Node                                                                                                              | <= 100 ms  | 174.329 ms       | missed (known) |
| T-2  | `degree` + 400 KB readback at 100k (core resident), Node                                                                                                               | <= 2 ms    | 0.716 ms         | met            |
| T-3  | Empty submit + 4-byte `readU32` round trip, Dawn in Node                                                                                                               | <= 0.1 ms  | 0.155 ms         | missed (known) |
| T-3  | Empty submit + 4-byte `readU32` round trip, Chromium (the <= 0.1 ms target is Dawn's)                                                                                  | recorded   | not yet measured | -              |
| T-4  | ForceAtlas2 exact tier, GPU time per iteration (profiler) at 10k                                                                                                       | <= 1 ms    | 0.972 ms         | met            |
| T-4  | ForceAtlas2 exact tier, GPU time per iteration (profiler) at 16k                                                                                                       | <= 2 ms    | 1.844 ms         | met            |
| T-5  | ForceAtlas2 per-frame cost, `step(1)` + the 12n readback at 10k, Chromium                                                                                              | <= 6 ms    | 2.600 ms         | met            |
| T-5  | ForceAtlas2 per-frame cost, `step(1)` + the 12n readback at 10k, Node                                                                                                  | recorded   | 1.357 ms         | recorded       |
| T-5  | ForceAtlas2 per-frame cost, `step(1)` + the 12n readback at 100k on the grid tier, Chromium                                                                            | <= 12 ms   | 6.450 ms         | met            |
| T-5  | ForceAtlas2 per-frame cost, `step(1)` + the 12n readback at 100k on the grid tier, Node                                                                                | recorded   | 4.492 ms         | recorded       |
| T-6  | ForceAtlas2 grid tier, GPU time per iteration (profiler) at 100k 2D                                                                                                    | <= 10 ms   | 1.507 ms         | met            |
| T-6  | ForceAtlas2 grid tier, GPU time per iteration (profiler) at 1M 2D                                                                                                      | <= 100 ms  | 28.246 ms        | met            |
| T-6  | ForceAtlas2 grid tier, GPU time per iteration (profiler) at 100k 3D                                                                                                    | <= 20 ms   | 3.736 ms         | met            |
| T-7  | Attraction gather (the `fa2-attraction` pass of the grid tier), GPU time per iteration (profiler) at 1M / 10M                                                          | <= 15 ms   | 14.025 ms        | met            |
| T-8  | PageRank, 100 iterations, wall end to end including the upload, at 100k / 1M                                                                                           | <= 150 ms  | 42.576 ms        | met            |
| T-8  | PageRank, 100 iterations, wall end to end including the upload, at 1M / 10M                                                                                            | <= 1500 ms | 1092.799 ms      | met            |
| T-9  | Weakly connected components (Afforest), wall end to end including the upload and the label readback, at 1M / 10M (the upload is T-1)                                   | recorded   | 290.695 ms       | recorded       |
| T-9  | Weakly connected components (Afforest), core resident, including the label readback, at 1M / 10M                                                                       | <= 100 ms  | not yet measured | -              |
| T-9  | Weakly connected components (Afforest), wall end to end including the upload and the label readback, at 100k / 1M                                                      | recorded   | 28.475 ms        | recorded       |
| T-9  | Weakly connected components (Afforest), core resident, including the label readback, at 100k / 1M                                                                      | recorded   | not yet measured | -              |
| T-14 | Fruchterman-Reingold exact tier, GPU time per iteration (profiler) at 10k                                                                                              | recorded   | 0.918 ms         | recorded       |
| T-14 | Fruchterman-Reingold exact tier, GPU time per iteration (profiler) at 100k (`repulsion: "exact"`)                                                                      | recorded   | 51.708 ms        | recorded       |
| T-14 | Spring-electrical preset, GPU time per iteration (profiler) at 10k                                                                                                     | recorded   | 1.051 ms         | recorded       |
| T-14 | Spring-electrical preset, GPU time per iteration (profiler) at 100k (`repulsion: "exact"`)                                                                             | recorded   | 57.475 ms        | recorded       |
| T-10 | BFS direction-optimizing (`breadthFirstSearch`), wall end to end including the upload, from node 0 of the undirected RMAT at 1M / 10M (a contract on the dev box only) | <= 100 ms  | 175.118 ms       | missed         |
| T-10 | BFS top-down, the same traversal at 1M / 10M                                                                                                                           | recorded   | 162.658 ms       | recorded       |
| T-10 | BFS direction-optimizing, the same traversal at 100k / 1M                                                                                                              | recorded   | 28.818 ms        | recorded       |
| T-10 | BFS on the 1000 x 1000 grid from a corner (1,999 levels), wall including the upload (a contract on the dev box only)                                                   | <= 1500 ms | 821.879 ms       | met            |
| T-10 | `sssp` (the near-far queue), wall end to end including the upload, random f32 weights in [0.1, 10), at 1M / 10M                                                        | recorded   | 503.865 ms       | recorded       |
| T-10 | `sssp`, the same run at 100k / 1M                                                                                                                                      | recorded   | 106.239 ms       | recorded       |

Known misses on this class, which `bench:compare` reports without failing:

- T-1: host-side copy cost of a datacenter card behind a cloud vCPU (the README's CI-lane section); the 1M / 10M upload misses on the dev box too (docs/decisions/G1.md section 7).
- T-2: readback and submit latency of a datacenter card behind a cloud vCPU (the README's CI-lane section); met on the dev box.
- T-3: submit latency of the cloud runner; on the dev box the row misses too whenever the SM clock has dropped to idle (G3-F2 of docs/decisions/G3.md section 10).
- T-7: the pass's 16 MiB working set does not fit the T4's 4 MiB L2, and two T4 instances read 13.8 and 18.2 ms on the same work (G4-F16 and G4-F21 of docs/decisions/G4.md).

<!-- /targets-table:gpu-linux-t4 -->

The exact curve (the `layout-exact` group: 2D, E = 10n, seeded G(n, m), one simulation per rung; ms / iteration from the profiler):

| n     | ms / iteration | step(1) wall (ms) | pairs / s |
| ----- | -------------- | ----------------- | --------- |
| 1024  | 0.340          | 0.711             | 3.08e+9   |
| 4096  | 0.431          | 0.814             | 3.90e+10  |
| 8192  | 0.797          | 1.172             | 8.42e+10  |
| 10000 | 0.972          | 1.359             | 1.03e+11  |
| 16384 | 1.953          | 2.383             | 1.37e+11  |
| 32768 | 6.861          | 7.394             | 1.57e+11  |
| 65536 | 25.236         | 26.366            | 1.70e+11  |

## Development

```bash
pnpm install                                      # at the monorepo root
cd webgpu-graph-algorithms
pnpm run build:all                                # tsc + the vite bundle + the d.ts shims
pnpm run lint                                     # eslint + tsc --noEmit + the strict-consumer compile
pnpm exec vitest run --project=node --project=node-gpu-alone   # the node suite on the default adapter
pnpm run coverage                                 # the node suite with the 80 / 80 / 75 / 80 thresholds
node scripts/run-browser-project.js               # the browser smoke suite (SwiftShader by default)
node scripts/gpu-report.js                        # the adapter report and the policy verdict (after build)
cd .. && pnpm exec knip                           # unused files / exports / dependencies
```

Environment variables of the test harness (plan section 12.2):

| Variable                                  | Default lane (GitHub, software) | GPU lane (NVIDIA T4) | Local (dev box)                                                     |
| ----------------------------------------- | ------------------------------- | -------------------- | ------------------------------------------------------------------- |
| `GRAPHTY_GPU_ADAPTER`                     | `llvmpipe`                      | unset                | unset (NVIDIA) or `llvmpipe` to mirror CI                           |
| `GRAPHTY_GPU_REQUIRE`                     | `any`                           | `nvidia`             | unset (skip with a printed reason) or `hardware`                    |
| `GRAPHTY_BROWSER_GPU`                     | `swiftshader`                   | `nvidia`             | `nvidia` (needs the libEGL tree)                                    |
| `GRAPHTY_GPU_NO_SUBGROUPS`                | `1` in a second pass            | `1` in a second pass | unset                                                               |
| `GRAPHTY_GPU_INSPECT`                     | unset                           | unset                | `1` to enable `sim.inspect(name)` / `debugRunStages` in test builds |
| `GRAPHTY_NOISE_FLOOR_WRITE`               | unset                           | unset                | `1` to (re)write this adapter's noise fixtures                      |
| `GRAPHTY_DAWN_FEATURES`                   | unset                           | unset                | optional Dawn toggles                                               |
| `GRAPHTY_EGL_LIB_DIR` / `LD_LIBRARY_PATH` | --                              | unset                | the extracted libEGL tree                                           |
| `VK_DRIVER_FILES`                         | the lavapipe ICD                | unset                | unset                                                               |
| `XDG_RUNTIME_DIR`                         | `/tmp`                          | `/tmp`               | `/tmp`                                                              |

`GRAPHTY_GPU_REQUIRE` is the one policy switch: unset skips tests that need an adapter (with the reason
printed), `any` fails when no adapter exists, `hardware` additionally rejects lavapipe / SwiftShader, a
vendor name (`nvidia`) additionally requires that vendor. A wrong result is never a skip. Every f32 tolerance
of the layout tests is derived from `benchmarks/results/noise-floor.json` (the measured summation noise across
the subgroup twins, lavapipe, SwiftShader and NVIDIA; a tolerance is at most 10x its floor), every kernel ships
with sabotage mutations that must fail its test by 10x that tolerance, and every kernel result is compared
twice for bitwise determinism before it is compared to an oracle (plan section 11.9).
