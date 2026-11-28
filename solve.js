// Faster drop-in for makefun-diff 1.0.0: same edit-script rule (Myers greedy search over the
// prefix/suffix-trimmed middle, furthest-into-old wins, deletion wins ties, no edge pruning,
// first path reaching both ends), implemented with integer line ids, typed-array diagonals
// and snapshot backtracking instead of per-step path objects.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const SENT = -1073741824; // "no path" marker in diagonal rows (real oldPos is always >= -1)

/**
 * Intern a text's lines to integer ids (one map shared by both texts, so ids compare across
 * them). Lines are interned by content; every line but a text's last ends in "\n", so a bare
 * last line gets a sentinel-suffixed key and can never equal the same content with a newline.
 * Stores the line contents (no "\n") in linesOut and returns { ids, bare }.
 */
function intern(text, map, linesOut) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const bare = parts[last] !== '';
  const count = last + (bare ? 1 : 0);
  const ids = new Int32Array(count);
  for (let i = 0; i < last; i++) {
    const content = parts[i];
    linesOut.push(content);
    let id = map.get(content);
    if (id === undefined) { id = map.size; map.set(content, id); }
    ids[i] = id;
  }
  if (bare) {
    const key = parts[last] + '\u0001';
    linesOut.push(parts[last]);
    let id = map.get(key);
    if (id === undefined) { id = map.size; map.set(key, id); }
    ids[last] = id;
  }
  return { ids, bare };
}

/**
 * The edit runs of aIds[a0..a1) into bIds[b0..b1) under the house rule, appended to `runs`
 * as {kind, count} with kind KEEP/DELETE/INSERT. Mirrors the reference search step for step:
 * rows[d][ci] is the furthest old position (last consumed index, -1 for none) a path of d
 * edits reaches on diagonal k = 2*ci - d, after its snake; SENT where no path reaches.
 */
function editRuns(aIds, a0, a1, bIds, b0, b1, runs) {
  const aLen = a1 - a0;
  const bLen = b1 - b0;
  if (aLen === 0 && bLen === 0) return;
  if (aLen === 0) { runs.push({ kind: INSERT, count: bLen }); return; }
  if (bLen === 0) { runs.push({ kind: DELETE, count: aLen }); return; }

  const rows = [];
  let prev = new Int32Array(1);
  {
    // d = 0: the initial snake on diagonal 0.
    let x = -1;
    let y = -1;
    while (x + 1 < aLen && y + 1 < bLen && aIds[a0 + x + 1] === bIds[b0 + y + 1]) { x++; y++; }
    prev[0] = x;
    rows.push(prev);
    if (x + 1 >= aLen && y + 1 >= bLen) {
      if (x >= 0) runs.push({ kind: KEEP, count: x + 1 });
      return;
    }
  }
  let foundD = -1;
  let foundK = 0;
  let foundX = -1;
  const maxD = aLen + bLen;
  for (let d = 1; d <= maxD && foundD < 0; d++) {
    const curr = new Int32Array(d + 1);
    // Diagonal k = 2*ci - d; the deletion candidate is prev[ci - 1] (diagonal k - 1),
    // the insertion candidate prev[ci] (diagonal k + 1), each absent outside its range.
    let k = -d;
    for (let ci = 0; ci <= d; ci++, k += 2) {
      const remX = ci > 0 ? prev[ci - 1] : SENT;
      const addX = ci < d ? prev[ci] : SENT;
      const canRemove = remX !== SENT && remX + 1 < aLen;
      const canAdd = addX !== SENT && addX - k < bLen;
      if (!canRemove && !canAdd) { curr[ci] = SENT; continue; }
      const byDeletion = canRemove ? remX + 1 : -2;
      const byInsertion = canAdd ? addX : -2;
      let x = byDeletion >= byInsertion ? remX + 1 : addX;
      let y = x - k;
      while (x + 1 < aLen && y + 1 < bLen && aIds[a0 + x + 1] === bIds[b0 + y + 1]) { x++; y++; }
      curr[ci] = x;
      if (x + 1 >= aLen && y + 1 >= bLen) { foundD = d; foundK = k; foundX = x; break; }
    }
    rows.push(curr);
    prev = curr;
  }
  if (foundD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from (foundD, foundK): at each level re-derive the forward choice from the
  // stored row d-1 with the same rule, then the snake is the gap to that move's landing x.
  const segs = []; // reversed pairs: moveKind, snakeAfter
  let k = foundK;
  let x = foundX;
  for (let d = foundD; d >= 1; d--) {
    const prow = rows[d - 1];
    const ci = (k + d) >> 1;
    const remX = ci > 0 ? prow[ci - 1] : SENT;
    const addX = ci < d ? prow[ci] : SENT;
    const canRemove = remX !== SENT && remX + 1 < aLen;
    const canAdd = addX !== SENT && addX - k < bLen;
    const byDeletion = canRemove ? remX + 1 : -2;
    const byInsertion = canAdd ? addX : -2;
    let kind;
    let xMid;
    let xPrev;
    if (byDeletion >= byInsertion) { kind = DELETE; xMid = remX + 1; xPrev = remX; k = k - 1; }
    else { kind = INSERT; xMid = addX; xPrev = addX; k = k + 1; }
    segs.push(kind, x - xMid);
    x = xPrev;
  }
  // The d = 0 snake is what remains in x (last consumed index), i.e. x + 1 kept lines.
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const lastRun = runs[runs.length - 1];
    if (lastRun !== undefined && lastRun.kind === kind) lastRun.count += count;
    else runs.push({ kind, count });
  };
  pushRun(KEEP, x + 1);
  for (let i = segs.length - 2; i >= 0; i -= 2) {
    pushRun(segs[i], 1);
    pushRun(KEEP, segs[i + 1]);
  }
}

/** makefun-diff 1.0.0's patch of input.old into input.new, byte for byte. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // The intern sentinel assumes no line content ends in \u0001; fall back to exact line
  // strings (the reference's own tokens) if one ever did.
  const safe = !input.old.includes('\u0001') && !input.new.includes('\u0001');
  const map = new Map();
  const aLines = [];
  const bLines = [];
  let aIds;
  let bIds;
  let aBare = false;
  let bBare = false;
  if (safe) {
    const ra = intern(input.old, map, aLines);
    const rb = intern(input.new, map, bLines);
    aIds = ra.ids; aBare = ra.bare;
    bIds = rb.ids; bBare = rb.bare;
  } else {
    const internExact = (text, linesOut) => {
      const parts = text.split('\n');
      const last = parts.length - 1;
      const count = last + (parts[last] !== '' ? 1 : 0);
      const ids = new Int32Array(count);
      for (let i = 0; i < last; i++) {
        const line = parts[i] + '\n';
        linesOut.push(line);
        let id = map.get(line);
        if (id === undefined) { id = map.size; map.set(line, id); }
        ids[i] = id;
      }
      if (parts[last] !== '') {
        const line = parts[last];
        linesOut.push(line);
        let id = map.get(line);
        if (id === undefined) { id = map.size; map.set(line, id); }
        ids[last] = id;
      }
      return ids;
    };
    aIds = internExact(input.old, aLines);
    bIds = internExact(input.new, bLines);
    // Lines already carry their newline or its absence: write them verbatim below.
    const verbatim = (op, lines, i) => {
      const line = lines[i];
      return line.endsWith('\n') ? op + line : op + line + '\n%\n';
    };
    return finish(aIds, bIds, aLines, bLines, verbatim);
  }

  // A line as the patch writes it: op, content, "\n", plus a "%" line when the line is its
  // text's bare last line (no newline of its own).
  const writtenA = (op, i) => (aBare && i === aLines.length - 1 ? op + aLines[i] + '\n%\n' : op + aLines[i] + '\n');
  const writtenB = (op, i) => (bBare && i === bLines.length - 1 ? op + bLines[i] + '\n%\n' : op + bLines[i] + '\n');
  return finish(aIds, bIds, aLines, bLines, null, writtenA, writtenB);
}

function finish(aIds, bIds, aLines, bLines, verbatim, writtenA, writtenB) {
  const n = aIds.length;
  const m = bIds.length;
  const wA = verbatim !== null ? (op, i) => verbatim(op, aLines, i) : writtenA;
  const wB = verbatim !== null ? (op, i) => verbatim(op, bLines, i) : writtenB;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  editRuns(aIds, prefix, n - suffix, bIds, prefix, m - suffix, runs);
  if (suffix > 0) {
    const lastRun = runs[runs.length - 1];
    if (lastRun !== undefined && lastRun.kind === KEEP) lastRun.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prevC = h !== undefined ? h[h.length - 1] : undefined;
    if (prevC !== undefined && c.o - (prevC.o + prevC.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const lastC = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (lastC.o + lastC.dels));
    const oldEnd = lastC.o + lastC.dels + after;
    const newEnd = lastC.p + lastC.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(wA('=', at));
      for (let i = 0; i < c.dels; i++) out.push(wA('-', c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(wB('+', c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(wA('=', at));
  }
  return out.join('');
}
