# diff-speed-01-20261127

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/ixuxoinzo/diff-speed-01-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/ixuxoinzo/diff-speed-01-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0, for make.fun's "Diff two texts faster" bounty. It returns makefun-diff's answer exactly — byte for byte, on every input — and runs it in about a quarter of the CPU time (whole driver; about a sixth warmed).

## What it does

`run(input)` returns make.fun's own patch of `{ old, new }`, two texts, exactly as makefun-diff 1.0.0 does: same line splitting (cut after every `\n`, a last line without one is a line too), same common prefix/suffix trim, same Myers greedy search with make.fun's deletion-wins tie-break, same patch and hunk layout (`makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, `@ os ol ns nl`, `=`/`-`/`+` lines, 3 kept lines of context, runs at most 6 kept lines apart sharing a hunk, `%` after a line with no trailing newline).

## Why it is faster

Profiling the baseline on the practice set showed the bottleneck clearly: for a case of ~27,000 lines with edit distance ~3,800, Myers runs ~7 million `(d, k)` steps, but the snake walks only ~28,000 lines in total. The cost is not string comparison — it is the ~7 million path objects `addToPath` allocates (plus one component object per snake). This entry removes that cost and nothing else:

- **Lines are interned to integers once per case** (one `Map`), so the search compares integers, never strings. Measured: dropping interning and comparing strings in the snake costs ~2x.
- **No path objects.** The furthest-x table of every `d` is kept as one typed-array row per `d` (`rows[d][t]` is the furthest old-line count on diagonal `k = 2t - d` after `d` edits; Uint16 rows when the old text has under 65,535 lines, else Int32 rows), each row with a sentinel guard at both ends so an out-of-range diagonal reads as unreachable with no bounds check. The inner loop is a few integer loads, two comparisons and one store per `(d, k)`; nothing is allocated inside it except the next row. In the Uint16 loop the sentinel is 65,535, above every real `x`, so the candidate tests fold into the bounds checks (`dn < N` already excludes the sentinel; `up <= min(N, M + k)` is exactly the insertion's validity) — the same candidates, fewer operations; the Int32 loop keeps the explicit sentinel checks.
- **The edit script is rebuilt by walking the rows backwards** from `(D, N-M)` with the same candidate rule the forward pass used, so the deletion-wins tie-break reproduces the reference path exactly — including on the generator's deliberately tie-heavy cases (repeated runs grown/shrunk, moved blocks, doubled lines, swaps).
- **Patch lines are rendered straight from the split parts**, so no per-line strings are built for lines the patch never prints.
- **The search itself runs in WebAssembly.** The Myers forward search + backtrack is compiled from `myers.ts` (AssemblyScript, TypeScript source in this repository) to a 2.8 KB WebAssembly module, embedded as base64 in `solve.js` so the entry stays a single dependency-free ES module with no external file and no network access. It runs the same search as the pure-JS path — same candidates, same deletion-wins tie-break, same runs — only faster (native loop, ~1.7x the JS forward loop). It is used when the old text has under 65,535 lines; otherwise, or if WebAssembly is unavailable, the pure-JS search (`jsMyersRuns`, identical to the v1 entry) runs instead. Build it with `npx asc myers.ts --outFile myers.wasm --optimize --runtime stub --initialMemory 512 --maximumMemory 2048` (AssemblyScript 0.28) and base64 the output into `WASM_B64` in `solve.js`.

No state is kept between calls: every `run(input)` interns, searches and renders from scratch. The WebAssembly buffers are scratch, rewritten on every call. No cache across cases, no network, no dependencies — `solve.js` is a dependency-free ES module, `main.ts` is the house baseline's driver kept as is (including `--no-incremental-marking`).

## Verification

- Practice set: 4/4 answers byte-identical to `practice/reference/expected.json`; the kit's `grade-local` passes (`passed: 1`, L1 regrade reproduced byte for byte).
- 16 fresh cases drawn from the published generator with four new random seeds: 16/16 byte-identical to the oracle.
- 2,000 random small fuzz cases (tiny alphabets to force ties, CRLF, bare endings, mutations like the generator's) + 300 bigger random cases (200–600 lines, D up to ~600) + 30 edge cases (empty texts, one line, no trailing newline, `\r\n`, all-identical lines, 10,000-character lines, reversed texts, Uint16/Int32 boundaries at 65,534/65,535/65,536 lines) + 10 invalid inputs (same `TypeError` as the oracle): 0 mismatches. The WebAssembly path and the pure-JS fallback were verified separately against the same oracle.

## Benchmark (local, Node 24, this machine — compare only with the baseline measured beside it)

| | CPU time, 4-case set |
|---|---|
| makefun-diff 1.0.0 (house baseline) | ~1,650 ms fresh process, ~1,420 ms warmed |
| this entry | ~425 ms fresh process, ~240 ms warmed |

- `run()` only, warmed, interleaved in one process, median per case: baseline ~1,400 ms vs this entry ~240 ms per set — **~5.8x**.
- Fresh processes (no warmup, as the heat runs them): baseline ~1,631 ms vs this entry ~425 ms per set — **3.8x**.
- Whole driver (`node main.ts`, incl. startup + JSON parse/stringify), trimmed mean of 9 runs: baseline 1,962 ms vs this entry 681 ms — **2.9x** raw. The heat nets the null-entry control (~208 ms here) off every run, so the scored net is ~473 ms vs the baseline's ~1,754 ms.
- Peak RSS: within the 1,024 MB limit. Wall time per set ~1.3 s (limit 10 s).

## Run it

```sh
MAKEFUN_INPUT_DIR=<dir with cases.json> MAKEFUN_OUTPUT_DIR=<out dir> node main.ts
```

Node 22, standard library only. `main.ts` reads `cases.json` (`[{id, input}]`), answers each case alone with `run()` from `solve.js`, and writes `answers.json`.

---

<sub>Entered on [make.fun](https://make.fun/bounty/diff-speed-01-run-20261126)</sub>
