// Faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// Same answers, bit for bit, on every input: same line splitting, same
// common prefix/suffix trim, same Myers greedy search with make.fun's
// deletion-wins tie-break, same patch and hunk layout. What changes is only
// how the search is executed:
//
//   - Lines are interned to small integers once per case (one Map), so the
//     search compares integers, never strings.
//   - The search keeps no path objects: the furthest-x table of every d is
//     kept as one typed-array row per d (rows[d][t] is the furthest old-lines
//     count on diagonal k = 2t - d after d edits; Uint16 rows when the old
//     text has under 65535 lines, else Int32 rows), each row with a sentinel
//     guard at both ends so an out-of-range diagonal reads as unreachable
//     with no bounds check. The inner loop is a few integer loads, two
//     comparisons and one store per (d, k); nothing is allocated inside it
//     except the next row.
//   - The edit script is rebuilt by walking the rows backwards from (D, N-M)
//     with the same candidate rule the forward pass used, so the tie-break
//     reproduces the reference path exactly.
//   - Patch lines are rendered straight from the split parts, so no per-line
//     strings are built for lines the patch never prints.
//
// No state is kept between calls: every run(input) interns, searches and
// renders from scratch.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

// Run kinds.
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * The edit runs of the middle (after prefix/suffix trim) of interned line
 * arrays A[0..N) into B[0..M): [{ kind, count }] in order, by the header's
 * rule (Myers greedy, deletion wins ties, snakes followed to the end).
 */
function myersRuns(A, aOff, N, B, bOff, M) {
  const km = N - M;
  // Rows hold x counts (0..N); with N < 65535 a Uint16 row halves the trace
  // memory, sentinel 65535, else Int32 rows with sentinel -1. The candidate
  // tests below check the sentinel explicitly, so both are exact.
  const SENT = N < 65535 ? 65535 : -1;
  const Row = N < 65535 ? Uint16Array : Int32Array;

  // d = 0: the snake from (0, 0). Row 0 holds one value, at index 1.
  let x = 0;
  let y = 0;
  const lim0 = N < M ? N : M;
  while (x < lim0 && A[aOff + x] === B[bOff + y]) {
    x++;
    y++;
  }
  const rows = [];
  let prev = new Row(3);
  prev[0] = -1;
  prev[1] = x;
  prev[2] = -1;
  rows.push(prev);

  let D = -1;
  if (N === 0 && M === 0) {
    D = 0;
  } else {
    for (let d = 1; ; d++) {
      const cur = new Row(d + 3);
      cur[0] = -1;
      cur[d + 2] = -1;
      let k = -d;
      let mk = M - d; // M + k
      for (let t = 0; t <= d; t++) {
        const dn = prev[t]; // furthest x on diagonal k - 1 at d - 1
        const up = prev[t + 1]; // furthest x on diagonal k + 1 at d - 1
        // Deletion candidate x is dn + 1, insertion candidate x is up;
        // deletion wins when both reach the same point (dn + 1 >= up).
        // An unreachable diagonal (or one blocked by a text's end) scores -1.
        const dv = dn !== SENT && dn < N ? dn + 1 : -1;
        const iv = up !== SENT && up - 1 < mk ? up : -1;
        let nx = dv >= iv ? dv : iv;
        if (nx >= 0) {
          let ny = nx - k;
          const lim = N < mk ? N : mk;
          while (nx < lim && A[aOff + nx] === B[bOff + ny]) {
            nx++;
            ny++;
          }
        }
        cur[t + 1] = nx;
        k += 2;
        mk += 2;
      }
      rows.push(cur);
      prev = cur;
      // Only diagonal km = N - M can be at both ends.
      if (d >= (km < 0 ? -km : km) && ((d - km) & 1) === 0) {
        if (cur[((d + km) / 2) + 1] === N) {
          D = d;
          break;
        }
      }
      if (d >= N + M) throw new Error('makefun-diff: the search ended without reaching both ends');
    }
  }

  // Walk the rows backwards from (D, km) to rebuild the runs.
  const rev = [];
  let k = km;
  for (let d = D; d >= 1; d--) {
    const row = rows[d];
    const prow = rows[d - 1];
    const t = (k + d) / 2;
    const xCur = row[t + 1];
    const dn = prow[t];
    const up = prow[t + 1];
    const dv = dn !== SENT && dn < N ? dn + 1 : -1;
    const iv = up !== SENT && up - 1 < M + k ? up : -1;
    let del;
    let xEdit;
    if (dv >= 0 && dv >= iv) {
      del = true;
      xEdit = dv;
    } else if (iv >= 0) {
      del = false;
      xEdit = iv;
    } else {
      throw new Error('makefun-diff: backtrack reached an unreachable diagonal');
    }
    const snake = xCur - xEdit;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: del ? DELETE : INSERT, count: 1 });
    k = del ? k - 1 : k + 1;
  }
  const xInit = rows[0][1];
  if (xInit > 0) rev.push({ kind: KEEP, count: xInit });

  // Reverse, merging neighbours of one kind.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs.length === 0 ? undefined : runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** make.fun's own patch of input.old into input.new (the header's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Lines, split after every '\n'; the last part is a bare line when non-empty.
  const op = oldText.split('\n');
  const np = newText.split('\n');
  const oldBare = op[op.length - 1] !== '';
  const newBare = np[np.length - 1] !== '';
  const n = op.length - 1 + (oldBare ? 1 : 0);
  const m = np.length - 1 + (newBare ? 1 : 0);

  // Intern newline-terminated lines by their part (the '\n' is implied); a
  // bare last line lives in its own id space so "foo" never equals "foo\n",
  // while the two texts' bare last lines share an id when they are equal.
  const map = new Map();
  let nextId = 0;
  const a = new Int32Array(n);
  const b = new Int32Array(m);
  const aNl = oldBare ? n - 1 : n;
  const bNl = newBare ? m - 1 : m;
  for (let i = 0; i < aNl; i++) {
    const s = op[i];
    let id = map.get(s);
    if (id === undefined) {
      id = nextId++;
      map.set(s, id);
    }
    a[i] = id;
  }
  for (let i = 0; i < bNl; i++) {
    const s = np[i];
    let id = map.get(s);
    if (id === undefined) {
      id = nextId++;
      map.set(s, id);
    }
    b[i] = id;
  }
  if (oldBare && newBare) {
    if (op[op.length - 1] === np[np.length - 1]) {
      a[n - 1] = nextId;
      b[m - 1] = nextId;
      nextId++;
    } else {
      a[n - 1] = nextId++;
      b[m - 1] = nextId++;
    }
  } else if (oldBare) {
    a[n - 1] = nextId++;
  } else if (newBare) {
    b[m - 1] = nextId++;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs.length === 0 ? undefined : runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  pushRun(KEEP, prefix);
  const mid = myersRuns(a, prefix, n - prefix - suffix, b, prefix, m - prefix - suffix);
  for (const r of mid) pushRun(r.kind, r.count);
  pushRun(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length === 0 ? undefined : changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length === 0 ? undefined : hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // One patch line per covered line, rendered from the split parts: line i of
  // a text ends with '\n' unless it is that text's bare last line.
  const lineOut = (mark, parts, i, total, bare) =>
    i < total - 1 || !bare ? mark + parts[i] + '\n' : mark + parts[i] + '\n%\n';

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = first.o - CONTEXT > 0 ? first.o - CONTEXT : 0;
    const newStart = first.p - (first.o - oldStart);
    const after = n - (last.o + last.dels) < CONTEXT ? n - (last.o + last.dels) : CONTEXT;
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(lineOut('=', op, at, n, oldBare));
      for (let i = 0; i < c.dels; i++) out.push(lineOut('-', op, c.o + i, n, oldBare));
      for (let i = 0; i < c.ins; i++) out.push(lineOut('+', np, c.p + i, m, newBare));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(lineOut('=', op, at, n, oldBare));
  }
  return out.join('');
}
