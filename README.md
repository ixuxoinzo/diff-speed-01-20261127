# diff-speed-01-20261127

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/ixuxoinzo/diff-speed-01-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/ixuxoinzo/diff-speed-01-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0, for make.fun's "Diff two texts faster" bounty. It returns makefun-diff's answer exactly — byte for byte, on every input — and runs it in about a third of the CPU time of the v3 entry (whole driver; about half warmed).

## What it does

`run(input)` returns make.fun's own patch of `{ old, new }`, two texts, exactly as makefun-diff 1.0.0 does: same line splitting (cut after every `\n`, a last line without one is a line too), same common prefix/suffix trim, same Myers greedy search with make.fun's deletion-wins tie-break, same patch and hunk layout (`makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, `@ os ol ns nl`, `=`/`-`/`+` lines, 3 kept lines of context, runs at most 6 kept lines apart sharing a hunk, `%` after a line with no trailing newline).

## Why it is faster

Profiling the baseline on the practice set showed the bottleneck clearly: for a case of ~27,000 lines with edit distance ~3,800, Myers runs ~7 million `(d, k)` steps, but the snake walks only ~28,000 lines in total. The cost is not string comparison — it is the ~7 million path objects `addToPath` allocates (plus one component object per snake). This entry removes that cost and nothing else:

- **Lines are interned to integers once per case** (one `Map`), so the search compares integers, never strings. Measured: dropping interning and comparing strings in the snake costs ~2x.
- **No path objects.** The furthest-x table of every `d` is kept as one typed-array row per `d` (`rows[d][t]` is the furthest old-line count on diagonal `k = 2t - d` after `d` edits; Uint16 rows when the old text has under 65,535 lines, else Int32 rows), each row with a sentinel guard at both ends so an out-of-range diagonal reads as unreachable with no bounds check. The inner loop is a few integer loads, two comparisons and one store per `(d, k)`; nothing is allocated inside it except the next row. In the Uint16 loop the sentinel is 65,535, above every real `x`, so the candidate tests fold into the bounds checks (`dn < N` already excludes the sentinel; `up <= min(N, M + k)` is exactly the insertion's validity) — the same candidates, fewer operations; the Int32 loop keeps the explicit sentinel checks.
- **The edit script is rebuilt by walking the rows backwards** from `(D, N-M)` with the same candidate rule the forward pass used, so the deletion-wins tie-break reproduces the reference path exactly — including on the generator's deliberately tie-heavy cases (repeated runs grown/shrunk, moved blocks, doubled lines, swaps).
- **Patch lines are rendered straight from the split parts**, so no per-line strings are built for lines the patch never prints.
- **The search itself runs in WebAssembly.** The Myers forward search + backtrack is compiled from `myers.ts` (AssemblyScript, TypeScript source in this repository) to a 3.3 KB WebAssembly module, embedded as base64 in `solve.js` so the entry stays a single dependency-free ES module with no external file and no network access. It runs the same search as the pure-JS path — same candidates, same deletion-wins tie-break, same runs — only faster (native loop, ~1.7x the JS forward loop). It is used when the old text has under 65,535 lines; otherwise, or if WebAssembly is unavailable, the pure-JS search (`jsMyersRuns`, identical to the v1 entry) runs instead. Build it with `npx asc myers.ts --outFile myers.wasm --optimize --runtime stub --initialMemory 512 --maximumMemory 2048 --enable simd` (AssemblyScript 0.28) and base64 the output into `WASM_B64` in `solve.js`.
- **v3: the WASM forward loop is SIMD-vectorized (i32x4, 4 diagonals per step).** The trace is an Int32Array (SENT = -1, so no lane overflows) and the candidate math per lane is exactly the scalar Int32 rule; snakes stay scalar per lane. Measured: the Myers loop is ~1.2x the scalar WASM loop on the practice set. The candidate math alone is ~5.5x in isolation (microbenchmark), but the full loop is dominated by the per-(d, k) snake check and trace traffic, so SIMD only buys ~20%. A two-pass variant (vector candidates, then a scalar snake pass) measured the same (~1.18x), confirming the snake check is the wall, not the candidate math. Lesson: this path cannot reach the current top 10 (cutoff ~140 ms on the board, ~67 ms net local) — that would need cutting the ~28M (d, k) iterations themselves (bit-parallel Myers or certified anchors), not accelerating them.
- **v4: the WASM forward loop is BANDED to diagonals |k| <= 512.** That is the cut the v3 lesson pointed at: for a case of ~27,000 lines with edit distance ~3,800, the unbanded search visits ~7.2M (d, k) pairs, but the greedy path itself never leaves |k| <= 320 (measured on all 4 practice cases: max 242..316), so the band holds the whole search with margin and the loop visits ~1.9M pairs (~3.7x fewer). The banded trace rows use a compact layout (row d holds only its in-band diagonals plus a SENT guard at each end, so the guard trick still needs no bounds checks) and use ~4x less trace memory. Measured: the search itself is ~2.8x faster (65 ms vs 165 ms per 4-case set, warmed); `run()` warmed is ~116 ms vs v3's ~205 ms. Safety: the core returns -1 whenever the band could matter (|N-M| > 512, the search runs past N+M without reaching both ends, or the found path comes within 64 of the band edge), and `solve.js` then runs the exact unbanded pure-JS search — so a banded answer is never wrong, only slower on weird inputs. Verified byte-identical on the practice set, 16 fresh generator cases and 4,000 fuzz cases (see Verification).

No state is kept between calls: every `run(input)` interns, searches and renders from scratch. The WebAssembly buffers are scratch, rewritten on every call. No cache across cases, no network, no dependencies — `solve.js` is a dependency-free ES module, `main.ts` is the house baseline's driver kept as is (including `--no-incremental-marking`).

## Verification

- Practice set: 4/4 answers byte-identical to `practice/reference/expected.json`; the kit's `grade-local` passes (`passed: 1`, L1 regrade reproduced byte for byte).
- 16 fresh cases drawn from the published generator with four new random seeds: 16/16 byte-identical to the oracle (v4 re-verified 29 Nov 2026: 0 mismatches, 10.6x faster than the baseline on those sets).
- 2,000 random small fuzz cases (tiny alphabets to force ties, CRLF, bare endings, mutations like the generator's) + 300 bigger random cases (200–600 lines, D up to ~600) + 30 edge cases (empty texts, one line, no trailing newline, `\r\n`, all-identical lines, 10,000-character lines, reversed texts, Uint16/Int32 boundaries at 65,534/65,535/65,536 lines) + 10 invalid inputs (same `TypeError` as the oracle): 0 mismatches. The WebAssembly path and the pure-JS fallback were verified separately against the same oracle.
- v4 extra fuzz (29 Nov 2026): 4,000 more random small cases (2 seeds × 2,000, same tie-heavy generator): 0 mismatches. The banded WASM path and the unbanded JS fallback were verified against the same oracle; the fallback triggers correctly when the band cannot hold (tested by forcing BAND below the practice max in a scratch build — not shipped).

## Benchmark (local, Node 24, this machine — compare only with the baseline measured beside it)

| | CPU time, 4-case set |
|---|---|
| makefun-diff 1.0.0 (house baseline) | ~1,650 ms fresh process, ~1,420 ms warmed |
| this entry (v3) | ~425–465 ms fresh process, ~200 ms warmed |
| this entry (v4) | ~300 ms fresh process, ~116 ms warmed (`run()` only); whole driver ~562 ms CPU vs v3's ~804 ms |

- `run()` only, warmed, interleaved in one process, median per case: baseline ~1,400 ms vs this entry ~116 ms per set — **~12x**.
- Fresh processes (no warmup, as the heat runs them): baseline ~1,631 ms vs this entry ~300 ms per set — **~5.4x**.
- Whole driver (`node main.ts`, incl. startup + JSON parse/stringify): v4 ~562 ms CPU vs v3 ~804 ms — **~1.43x**. The heat nets the null-entry control off every run, so the scored net is lower than this raw figure for every entry.
- Board estimate: v3's board number was 990 ms trimmed mean; scaling by the measured 1.43x whole-driver factor gives v4 ≈ **~690 ms** on the board — better than v3, but whether that reaches rank <50 depends on the board's cutoff, which this entry cannot see from here. The numbers move ±10% between runs on this shared machine; treat the estimate as ±15%.
- Peak RSS: within the 1,024 MB limit. Wall time per set ~1.3 s (limit 10 s).

## Run it

```sh
MAKEFUN_INPUT_DIR=<dir with cases.json> MAKEFUN_OUTPUT_DIR=<out dir> node main.ts
```

Node 22, standard library only. `main.ts` reads `cases.json` (`[{id, input}]`), answers each case alone with `run()` from `solve.js`, and writes `answers.json`.

---

<sub>Entered on [make.fun](https://make.fun/bounty/diff-speed-01-run-20261126)</sub>
