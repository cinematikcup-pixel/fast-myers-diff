// Fast drop-in for makefun-diff 1.0.0.
//
// Same answer as make.fun's own makefun-diff on every input, computed the
// same way its header states the rule: lines cut after every "\n", the
// common prefix then the common suffix kept, and between them Myers's greedy
// search that keeps, on each diagonal, the path reaching furthest into the
// old text and takes the deletion when a deletion and an insertion reach the
// same point, never moves past either text's end, prunes no edge diagonal,
// and follows every run of equal lines as far as it goes.
//
// Speed comes from representation and from pruning that cannot change the
// search's first path, never from a different search:
//   - the lines are interned to small integers once per case, while the
//     text is cut (one pass, sliced strings, no copies), so a snake step is
//     one integer compare;
//   - a patience pass (lines occurring exactly once in each text, in order,
//     plus the exact distance of each gap between them) gives an upper bound
//     U on the edit distance: any script it builds is a valid script, so
//     U is never below the true distance. The search then only visits
//     diagonals k with |k - (n - m)| <= U - d, because a path outside that
//     band needs more than U edits to reach the end and so cannot be the
//     first path, nor any of its ancestors. Halves the search.
//   - the search keeps its diagonals in one flat Int32Array, one row per
//     edit distance, with -1 sentinels padded at each row's ends, so the
//     inner loop does no allocation and no range checks.
// The path is recovered by walking those rows backwards with the same
// tie-break the forward search used, so the edit script it returns is the
// first path the reference search finds, exactly.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/**
 * A text cut into lines and interned in one pass. lines[i] is the line with
 * its "\n" (the last one without, when the text does not end in one), a slice
 * of the text, and ids[i] is its id under the map shared by both texts of a
 * case, so the same line in the old and the new text gets the same id.
 */
function tokenize(text, map) {
  // Count the lines first so the ids land in a typed array, not a JS array
  // of boxed numbers: the count pass is one native scan, and the ids then
  // fill in place with no allocation in the loop.
  let count = 1;
  let p = -1;
  while ((p = text.indexOf('\n', p + 1)) >= 0) count++;
  const lines = new Array(count);
  const ids = new Int32Array(count);
  let start = 0;
  let li = 0;
  while (true) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) {
      if (start < text.length) {
        const s = text.slice(start);
        lines[li] = s;
        ids[li] = internOf(s, map);
        li++;
      }
      break;
    }
    const s = text.slice(start, nl + 1);
    lines[li] = s;
    ids[li] = internOf(s, map);
    li++;
    start = nl + 1;
  }
  lines.length = li;
  return { lines, ids: ids.subarray(0, li) };
}

function internOf(s, map) {
  let id = map.get(s);
  if (id === undefined) {
    id = map.size;
    map.set(s, id);
  }
  return id;
}

/** Scratch rows for the gap distances, reused and grown as needed. */
const gapScratch = { v: new Int32Array(0), w: new Int32Array(0) };

/**
 * The exact Myers distance of a into b, forward only, keeping no rows: the
 * first d whose search reaches both ends. Only used on the small gaps
 * between patience anchors, where it is cheap.
 */
function myersDistance(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m;
  if (m === 0) return n;
  // Most gaps are one or two lines: answer those without the search.
  if (n === 1) {
    for (let j = 0; j < m; j++) if (b[j] === a[0]) return m - 1;
    return m + 1;
  }
  if (m === 1) {
    for (let i = 0; i < n; i++) if (a[i] === b[0]) return n - 1;
    return n + 1;
  }
  if (n === 2 && m === 2) {
    if (a[0] === b[0] && a[1] === b[1]) return 0;
    if (a[0] === b[1] && a[1] === b[0]) return 2;
    if (a[0] === b[0] || a[0] === b[1] || a[1] === b[0] || a[1] === b[1]) return 2;
    return 4;
  }
  const max = n + m;
  let V = gapScratch.v;
  let W = gapScratch.w;
  if (V.length < 2 * max + 3) {
    V = new Int32Array(2 * max + 3);
    W = new Int32Array(2 * max + 3);
    gapScratch.v = V;
    gapScratch.w = W;
  }
  V.fill(-1, 0, 2 * max + 3);
  W.fill(-1, 0, 2 * max + 3);
  const off = max + 1;
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  if (x >= n && x >= m) return 0;
  V[off] = x;
  for (let d = 1; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      const rem = V[off + k - 1];
      const add = V[off + k + 1];
      const canRemove = rem >= 0 && rem < n;
      const canAdd = add >= 0 && add - 1 - k < m;
      if (!canRemove && !canAdd) {
        W[off + k] = -1;
        continue;
      }
      const byDeletion = canRemove ? rem : -2;
      const byInsertion = canAdd ? add - 1 : -2;
      let X = byDeletion >= byInsertion ? rem + 1 : add;
      let Y = X - k;
      while (X < n && Y < m && a[X] === b[Y]) {
        X++;
        Y++;
      }
      W[off + k] = X;
      if (X >= n && Y >= m) return d;
    }
    const t = V;
    V = W;
    W = t;
  }
  return max;
}

/**
 * An upper bound on the edit distance of a into b, from a patience pass:
 * the lines occurring exactly once in each text, taken in order by their
 * longest increasing subsequence, are anchors; the gaps between them are
 * solved exactly. The anchors plus the gap scripts are a valid script, so
 * the sum of the gap distances is never below the true distance.
 */
function patienceUpperBound(a, b, nIds) {
  const n = a.length;
  const m = b.length;
  const cntA = new Int32Array(nIds);
  const cntB = new Int32Array(nIds);
  for (let i = 0; i < n; i++) cntA[a[i]]++;
  for (let j = 0; j < m; j++) cntB[b[j]]++;
  const posB = new Int32Array(nIds).fill(-1);
  for (let j = 0; j < m; j++) if (cntB[b[j]] === 1) posB[b[j]] = j;
  const seq = [];
  const seqA = [];
  for (let i = 0; i < n; i++) {
    const id = a[i];
    if (cntA[id] === 1 && cntB[id] === 1) {
      seq.push(posB[id]);
      seqA.push(i);
    }
  }
  // The longest increasing subsequence of seq, with its anchors recovered.
  const u = seq.length;
  const tails = [];
  const tailsIdx = [];
  const prev = new Int32Array(u).fill(-1);
  for (let i = 0; i < u; i++) {
    const v = seq[i];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tailsIdx[lo - 1];
    if (lo === tails.length) {
      tails.push(v);
      tailsIdx.push(i);
    } else {
      tails[lo] = v;
      tailsIdx[lo] = i;
    }
  }
  const anchors = [];
  let cur = tailsIdx.length > 0 ? tailsIdx[tailsIdx.length - 1] : -1;
  while (cur >= 0) {
    anchors.push([seqA[cur], seq[cur]]);
    cur = prev[cur];
  }
  anchors.reverse();
  let U = 0;
  let pa = -1;
  let pb = -1;
  const ends = [...anchors, [n, m]];
  for (const [xa, ya] of ends) {
    const ga = a.subarray(pa + 1, xa);
    const gb = b.subarray(pb + 1, ya);
    if (ga.length > 0 || gb.length > 0) U += myersDistance(ga, gb);
    pa = xa;
    pb = ya;
  }
  return U;
}

// ---------------------------------------------------------------- WebAssembly core
//
// The forward Myers search also runs in WebAssembly (myers.wat, in this
// repository, compiled with wabt's wat2wasm; the bytes below are that
// compile, base64). The module holds one memory: the caller copies the two
// interned id arrays into it, the search writes its diagonal rows there, and
// the path is read back down the rows by runsFromRows below, in JavaScript,
// so the WebAssembly part is only the forward search. Anything the module
// cannot do — a missing WebAssembly, a U too large for the rows, a search
// that finds no path — falls back to the JavaScript search, which answers
// the same way.

/** The compiled myers.wat, base64. */
const WASM_B64 =
  'AGFzbQEAAAABDAFgB39/f39/f38BfwMCAQAFBgEBEICABAcSAgZtZW1vcnkCAAVteWVycwAACocFAYQFARh/IAEgA2shG0EAIQcCQANAIAcgAU4NASAHIANODQEgACAHQQJ0aigCACACIAdBAnRqKAIARw0BIAdBAWohBwwACwsgBUF/NgIAIAVBBGogBzYCACAFQQhqQX82AgAgByABTiAHIANOcQRAIAZBADYCACAGQQRqQQA2AgBBAA8LQX8hHEEAIR1BACEeQQEhCAJAA0AgCCAESg0BIAUgCCAIQQVqbEEBdkECdGohCyAFIAhBAWsgCEEEamxBAXZBAnRqIQwgC0F/NgIAIAsgCEECakEEbGpBfzYCACAEIAhrIRogGyAaayENIA1BACAIa0gEQEEAIAhrIQ0LIBsgGmohDiAOIAhKBEAgCCEOCyANIAhrQQFxBEAgDUEBaiENCyAOIAhrQQFxBEAgDkEBayEOCyANIQkgDSAIakEBdSEKIAwgCkECdGohEyAMIApBAWpBAnRqIRQgCyAKQQFqQQJ0aiEVAkADQCAJIA5KDQEgEygCACEPIBQoAgAhECAPQQBOIA8gAUhxIREgEEEATiAQQQFrIAlrIANIcSESIBEgEnIEQCAPQX4gERshFiAQQQFrQX4gEhshFyAPQQFqIBAgFiAXThshGCAYIAlrIRkCQANAIBggAU4NASAZIANODQEgACAYQQJ0aigCACACIBlBAnRqKAIARw0BIBhBAWohGCAZQQFqIRkMAAsLIBUgGDYCACAYIAFOIBkgA05xBEAgCCEcIAkhHUEBIR4MAwsFIBVBfzYCAAsgCUECaiEJIApBAWohCiATQQRqIRMgFEEEaiEUIBVBBGohFQwACwsgHg0BIAhBAWohCAwACwsgBiAcNgIAIAZBBGogHTYCACAcDws=';

/** The largest U the WebAssembly rows are attempted for (the rows are about U squared over two entries). */
const WASM_MAX_U = 20000;

/** The instantiated module, once, or null where WebAssembly is unavailable. */
let wasmInstance = null;
let wasmFailed = false;

/** The module's instance, compiled and instantiated synchronously, once. */
function wasmModule() {
  if (wasmInstance !== null) return wasmInstance;
  if (wasmFailed) return null;
  try {
    const bytes = Buffer.from(WASM_B64, 'base64');
    const mod = new WebAssembly.Module(bytes);
    wasmInstance = new WebAssembly.Instance(mod, {});
    return wasmInstance;
  } catch {
    wasmFailed = true;
    return null;
  }
}

/**
 * The edit script's runs from the WebAssembly forward search, or null to
 * fall back to the JavaScript search. a and b hold interned line ids, U an
 * upper bound on their edit distance. The rows live in the module's memory;
 * runsFromRows reads them back through a view of it.
 */
function editRunsWasm(a, b, U) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (U > WASM_MAX_U) return null;
  const inst = wasmModule();
  if (inst === null) return null;
  const memory = inst.exports.memory;
  const myers = inst.exports.myers;
  const cap = ((U * (U + 5)) >> 1) + U + 3;
  // Layout: out (2 words), then a, then b, then the rows.
  const outPtr = 0;
  const aPtr = 16;
  const bPtr = aPtr + 4 * n;
  const bufPtr = bPtr + 4 * m;
  const needed = bufPtr + 4 * cap;
  const pages = (needed + 65535) >> 16;
  try {
    const have = memory.buffer.byteLength >> 16;
    if (pages > have) memory.grow(pages - have);
    const mem32 = new Int32Array(memory.buffer);
    mem32.set(a, aPtr >> 2);
    mem32.set(b, bPtr >> 2);
    const D = myers(aPtr, n, bPtr, m, U, bufPtr, outPtr);
    if (D < 0) return null;
    const kEnd = mem32[outPtr + 1];
    const bufView = new Int32Array(memory.buffer, bufPtr, cap);
    return runsFromRows(bufView, D, kEnd, n, m);
  } catch {
    return null;
  }
}

/**
 * The runs of the edit script of a into b: [{ kind, count }], in order.
 * a and b hold interned line ids, and U is an upper bound on their edit
 * distance (never below the true one). The search is the reference's, step
 * for step, on diagonals kept in one flat buffer: row d starts at
 * d * (d + 5) / 2 and holds a -1 sentinel, its d + 1 diagonal values, and a
 * -1 sentinel, so a diagonal's two predecessors sit at the previous row's
 * same index and the next one, with no range check. Only diagonals with
 * |k - (n - m)| <= U - d are visited: a path outside that band needs more
 * than U edits to reach the end, so it cannot be the first path found, nor
 * any step on the way to it. The first row to reach both ends ends the
 * search, and the script is read back down the rows with the same choice at
 * each step, so it is the reference's first path. The forward search runs
 * in WebAssembly where it can, and in JavaScript otherwise.
 */
function editRuns(a, b, U) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  const wasmRuns = editRunsWasm(a, b, U);
  if (wasmRuns !== null) return wasmRuns;
  const fwd = myersForwardJS(a, b, U);
  return runsFromRows(fwd.buf, fwd.D, fwd.kEnd, n, m);
}

/** The row offset: row d starts at d * (d + 5) / 2 entries. */
const rowOff = (d) => (d * (d + 5)) >> 1;

/** The JavaScript forward search: { buf, D, kEnd }. */
function myersForwardJS(a, b, U) {
  const n = a.length;
  const m = b.length;
  const kFinal = n - m;
  const cap = ((U * (U + 5)) >> 1) + U + 3;
  const buf = new Int32Array(cap);
  // d = 0: the snake from the start, diagonal 0.
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  buf[0] = -1;
  buf[1] = x;
  buf[2] = -1;
  let D = 0;
  let kEnd = 0;
  if (x < n || x < m) {
    D = -1;
    for (let d = 1; d <= U; d++) {
      const oC = rowOff(d);
      const oP = rowOff(d - 1);
      buf[oC] = -1;
      buf[oC + d + 2] = -1;
      const left = U - d;
      let kLo = Math.max(-d, kFinal - left);
      if (((kLo - d) % 2 + 2) % 2 !== 0) kLo++;
      let kHi = Math.min(d, kFinal + left);
      if (((kHi - d) % 2 + 2) % 2 !== 0) kHi--;
      let done = false;
      for (let k = kLo, idx = (kLo + d) >> 1; k <= kHi; k += 2, idx++) {
        const rem = buf[oP + idx];
        const add = buf[oP + idx + 1];
        const canRemove = rem >= 0 && rem < n;
        const canAdd = add >= 0 && add - 1 - k < m;
        if (!canRemove && !canAdd) {
          buf[oC + 1 + idx] = -1;
          continue;
        }
        // The deletion's point against the insertion's: the deletion wins ties.
        const byDeletion = canRemove ? rem : -2;
        const byInsertion = canAdd ? add - 1 : -2;
        let X = byDeletion >= byInsertion ? rem + 1 : add;
        let Y = X - k;
        while (X < n && Y < m && a[X] === b[Y]) {
          X++;
          Y++;
        }
        buf[oC + 1 + idx] = X;
        if (X >= n && Y >= m) {
          D = d;
          kEnd = k;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');
  }
  return { buf, D, kEnd };
}

/**
 * The runs of the edit script from a forward search's rows: [{ kind, count }],
 * in order. buf holds the rows (row d at rowOff(d): a -1 sentinel, its d + 1
 * diagonal values, a -1 sentinel), D the distance and kEnd the final diagonal.
 */
function runsFromRows(buf, D, kEnd, n, m) {
  // Walk the rows back down: at each step the same choice the forward
  // search made, then the snake that step ended with, newest first.
  const ops = [];
  let k = kEnd;
  for (let d = D; d >= 1; d--) {
    const oC = rowOff(d);
    const oP = rowOff(d - 1);
    const idx = (k + d) >> 1;
    const X = buf[oC + 1 + idx];
    const rem = buf[oP + idx];
    const add = buf[oP + idx + 1];
    const canRemove = rem >= 0 && rem < n;
    const canAdd = add >= 0 && add - 1 - k < m;
    const byDeletion = canRemove ? rem : -2;
    const byInsertion = canAdd ? add - 1 : -2;
    if (byDeletion >= byInsertion) {
      const before = rem + 1;
      for (let i = X - before; i > 0; i--) ops.push(KEEP);
      ops.push(DELETE);
      k = k - 1;
    } else {
      const before = add;
      for (let i = X - before; i > 0; i--) ops.push(KEEP);
      ops.push(INSERT);
      k = k + 1;
    }
  }
  for (let i = buf[1]; i > 0; i--) ops.push(KEEP);

  const runs = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const kind = ops[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count++;
    else runs.push({ kind, count: 1 });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new. */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const oldT = tokenize(input.old, map);
  const newT = tokenize(input.new, map);
  const a = oldT.lines;
  const b = newT.lines;
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left. Line ids
  // agree exactly when the lines do, so the prefix and suffix run on ids.
  const idsA = oldT.ids;
  const idsB = newT.ids;
  let prefix = 0;
  while (prefix < n && prefix < m && idsA[prefix] === idsB[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && idsA[n - 1 - suffix] === idsB[m - 1 - suffix]) suffix++;
  const midA = idsA.subarray(prefix, n - suffix);
  const midB = idsB.subarray(prefix, m - suffix);
  const U = patienceUpperBound(midA, midB, map.size);
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(midA, midB, U));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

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
    let c = changes.at(-1);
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
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
