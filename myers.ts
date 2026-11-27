// Myers greedy search + backtrack (makefun-diff rule), AssemblyScript.
// All buffers are AssemblyScript-managed (no fixed offsets into linear
// memory, so nothing collides with the runtime's own heap). JS writes the
// interned i32 line-id arrays into the A/B buffers (via ensureA/ensureB),
// calls myersRuns, then reads the runs from outBufPtr() as (kind, count)
// i32 pairs. kind: 0 keep, 1 delete, 2 insert.
// Mirrors solve.js v2's Uint16 fast loop exactly: SENT = 65535 > N, so
// dn < N already excludes the sentinel and up <= min(N, M + k) is exactly
// the insertion's validity; deletion wins ties in the backtrack.

const KEEP: i32 = 0;
const DELETE: i32 = 1;
const INSERT: i32 = 2;
const SENT: i32 = 65535;

let trace = new Uint16Array(1 << 20); // entries; grown geometrically
let rev = new Int32Array(1 << 14); // (kind, count) pairs, reverse order
let revLen: i32 = 0;
let aBuf = new Int32Array(1 << 16);
let bBuf = new Int32Array(1 << 16);
let outBuf = new Int32Array(1 << 14);

// JS: make room for N i32 ids, returns the byte pointer to write them at.
export function ensureA(n: i32): i32 {
  if (n > aBuf.length) aBuf = new Int32Array(n * 2);
  return aBuf.dataStart;
}
export function ensureB(n: i32): i32 {
  if (n > bBuf.length) bBuf = new Int32Array(n * 2);
  return bBuf.dataStart;
}
// JS: byte pointer of the runs output (valid after myersRuns returns).
export function outBufPtr(): i32 {
  return outBuf.dataStart;
}

function s(d: i32): i32 {
  return (d * (d + 5)) / 2;
}

function pushRev(kind: i32, count: i32): void {
  if (revLen * 2 + 2 > rev.length) {
    const nr = new Int32Array(rev.length * 2);
    nr.set(rev.subarray(0, revLen * 2));
    rev = nr;
  }
  unchecked(rev[revLen * 2] = kind);
  unchecked(rev[revLen * 2 + 1] = count);
  revLen++;
}

export function myersRuns(aOff: i32, N: i32, bOff: i32, M: i32): i32 {
  const aPtr: i32 = aBuf.dataStart;
  const bPtr: i32 = bBuf.dataStart;
  const km: i32 = N - M;
  // d = 0: the snake from (0, 0). Row 0 holds one value, at index 1.
  let x: i32 = 0;
  let y: i32 = 0;
  const lim0: i32 = N < M ? N : M;
  while (x < lim0 && load<i32>(aPtr + ((aOff + x) << 2)) == load<i32>(bPtr + ((bOff + y) << 2))) {
    x++;
    y++;
  }
  unchecked(trace[0] = SENT);
  unchecked(trace[1] = x);
  unchecked(trace[2] = SENT);
  let used: i32 = 3;
  let D: i32 = -1;
  if (N == 0 && M == 0) {
    D = 0;
  } else {
    for (let d: i32 = 1; ; d++) {
      const need: i32 = s(d) + d + 3;
      if (need > trace.length) {
        let nc: i32 = trace.length * 2;
        while (nc < need) nc *= 2;
        const nt = new Uint16Array(nc);
        nt.set(trace.subarray(0, used));
        trace = nt;
      }
      const prevBase: i32 = s(d - 1);
      const curBase: i32 = s(d);
      unchecked(trace[curBase] = SENT);
      unchecked(trace[curBase + d + 2] = SENT);
      let k: i32 = -d;
      let mk: i32 = M - d; // M + k
      for (let t: i32 = 0; t <= d; t++) {
        const dn: i32 = unchecked(trace[prevBase + t]);
        const up: i32 = unchecked(trace[prevBase + t + 1]);
        const lim: i32 = N < mk ? N : mk;
        const dv: i32 = dn < N ? dn + 1 : -1;
        const iv: i32 = up <= lim ? up : -1;
        let nx: i32 = dv >= iv ? dv : iv;
        if (nx >= 0) {
          let ny: i32 = nx - k;
          while (nx < lim && load<i32>(aPtr + ((aOff + nx) << 2)) == load<i32>(bPtr + ((bOff + ny) << 2))) {
            nx++;
            ny++;
          }
        }
        unchecked(trace[curBase + t + 1] = nx);
        k += 2;
        mk += 2;
      }
      used = curBase + d + 3;
      // Only diagonal km = N - M can be at both ends.
      if (d >= (km < 0 ? -km : km) && ((d - km) & 1) == 0) {
        if (unchecked(trace[curBase + ((d + km) / 2) + 1]) == N) {
          D = d;
          break;
        }
      }
      if (d >= N + M) throw new Error("makefun-diff: the search ended without reaching both ends");
    }
  }

  // Walk the rows backwards from (D, km) to rebuild the runs (reverse order).
  revLen = 0;
  let k: i32 = km;
  for (let d: i32 = D; d >= 1; d--) {
    const base: i32 = s(d);
    const pbase: i32 = s(d - 1);
    const t: i32 = (k + d) / 2;
    const xCur: i32 = unchecked(trace[base + t + 1]);
    const dn: i32 = unchecked(trace[pbase + t]);
    const up: i32 = unchecked(trace[pbase + t + 1]);
    const dv: i32 = dn < N ? dn + 1 : -1;
    const limB: i32 = N < M + k ? N : M + k;
    const iv: i32 = up <= limB ? up : -1;
    let del: bool;
    let xEdit: i32;
    if (dv >= 0 && dv >= iv) {
      del = true;
      xEdit = dv;
    } else if (iv >= 0) {
      del = false;
      xEdit = iv;
    } else {
      throw new Error("makefun-diff: backtrack reached an unreachable diagonal");
    }
    const snake: i32 = xCur - xEdit;
    if (snake > 0) pushRev(KEEP, snake);
    pushRev(del ? DELETE : INSERT, 1);
    k = del ? k - 1 : k + 1;
  }
  const xInit: i32 = unchecked(trace[1]);
  if (xInit > 0) pushRev(KEEP, xInit);

  // Reverse `rev`, merging neighbours of one kind, into outBuf.
  if (revLen * 2 > outBuf.length) outBuf = new Int32Array(revLen * 4);
  const outPtr: i32 = outBuf.dataStart;
  let outRuns: i32 = 0;
  let curKind: i32 = -1;
  let curCount: i32 = 0;
  for (let i: i32 = revLen - 1; i >= 0; i--) {
    const kind: i32 = unchecked(rev[i * 2]);
    const count: i32 = unchecked(rev[i * 2 + 1]);
    if (kind == curKind) {
      curCount += count;
    } else {
      if (curKind >= 0) {
        store<i32>(outPtr + outRuns * 8, curKind);
        store<i32>(outPtr + outRuns * 8 + 4, curCount);
        outRuns++;
      }
      curKind = kind;
      curCount = count;
    }
  }
  if (curKind >= 0) {
    store<i32>(outPtr + outRuns * 8, curKind);
    store<i32>(outPtr + outRuns * 8 + 4, curCount);
    outRuns++;
  }
  return outRuns;
}
