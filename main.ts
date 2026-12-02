// Nonogram solver — exact line deduction (dynamic programming over block
// placements), full probing (try both values of a cell, keep what both trials
// agree on, rule out what contradicts), and depth-first search on the most
// constrained line when probing stalls. The whole set shares one work
// budget, counted in line deductions — never the clock — so two runs of the
// same set agree byte for byte. Small puzzles are taken first so their
// points are banked before the big ones spend what is left.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Work is counted in line deductions (one deduceLine call = 1). The caps
// below are sized so the whole set finishes well inside the 60 s wall on a
// single CPU: the practice set's six smaller puzzles need under 90k between
// them, and the global cap bounds the four large ones.
const GLOBAL_WORK_BUDGET = 800000;
const work = { used: 0, limit: 0 };

class Timeout extends Error {}

// ---------------------------------------------------------------- puzzles

function parsePuzzle(text: string) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clueOf = (s: string) => {
    const t = s.trim();
    return t === '' || t === '0' ? [] : t.split(/\s+/).map(Number);
  };
  const rows = [];
  for (let y = 0; y < height!; y++) rows.push(clueOf(lines[1 + y]!));
  const cols = [];
  for (let x = 0; x < width!; x++) cols.push(clueOf(lines[1 + height! + x]!));
  return { width: width!, height: height!, rows, cols };
}

function gridToText(p: any, grid: Int8Array) {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) s += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(s);
  }
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------- line solver
// Scratch tables shared by every line solve (a solve never nests, so reuse
// is safe). Sized for the largest line this solver will ever see.

const MAXL = 256;
const MAXK = 128;
const fwdT = new Uint8Array((MAXK + 1) * (MAXL + 1));
const bwdT = new Uint8Array((MAXK + 1) * (MAXL + 2));
const fillMark = new Int32Array(MAXL + 1);
const lineBuf = new Int8Array(MAXL);
const lineOut = new Int8Array(MAXL);
const emptyPref = new Int32Array(MAXL + 1);
const filledPref = new Int32Array(MAXL + 1);
const dirtyRowScratch = new Uint8Array(MAXL);
const dirtyColScratch = new Uint8Array(MAXL);

// Decide every cell of one line that all fitting placements agree on.
// Returns false when no placement fits the clue and the known cells.
function deduceLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  // Prefix counts of cells already fixed empty / filled (scratch, reused).
  let fixedEmpty = 0;
  let fixedFilled = 0;
  for (let i = 0; i < L; i++) {
    if (line[i] === EMPTY) fixedEmpty++;
    else if (line[i] === FILLED) fixedFilled++;
    emptyPref[i + 1] = fixedEmpty;
    filledPref[i + 1] = fixedFilled;
  }
  const clearOfEmpty = (a: number, b: number) => emptyPref[b]! - emptyPref[a]! === 0;
  const clearOfFilled = (a: number, b: number) => filledPref[b]! - filledPref[a]! === 0;

  const W1 = L + 1;
  // fwd[j*W1 + i]: the first j blocks can occupy the first i cells.
  for (let i = 0; i <= L; i++) fwdT[i] = clearOfFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    fwdT[base] = 0;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      // cell i-1 stays empty, the j blocks end within i-1 cells
      if (fwdT[base + i - 1] === 1 && line[i - 1] !== FILLED) ok = 1;
      // or block j ends exactly at i
      const s = i - len;
      if (!ok && s >= 0 && clearOfEmpty(s, i)) {
        if (j === 1) ok = fwdT[s];
        else if (s >= 1 && line[s - 1] !== FILLED) ok = fwdT[prev + s - 1]!;
      }
      fwdT[base + i] = ok;
    }
  }
  if (fwdT[k * W1 + L] !== 1) return false;

  const W2 = L + 2;
  // bwd[j*W2 + i]: blocks j..k-1 can occupy cells i..L-1.
  for (let i = 0; i <= L; i++) bwdT[k * W2 + i] = clearOfFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    bwdT[base + L] = 0;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwdT[base + i + 1] === 1) ok = 1;
      const e = i + len;
      if (!ok && e <= L && clearOfEmpty(i, e)) {
        if (j === k - 1) ok = bwdT[k * W2 + e]!;
        else if (e < L && line[e] !== FILLED) ok = bwdT[next + e + 1]!;
      }
      bwdT[base + i] = ok;
    }
  }

  fillMark.fill(0, 0, L + 1);
  for (let c = 0; c < L; c++) out[c] = UNKNOWN;
  // A cell can stay empty when some split of the blocks passes over it.
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwdT[j * W1 + c] === 1 && bwdT[j * W2 + c + 1] === 1) {
        out[c] = EMPTY; // provisional: may also be fillable
        break;
      }
    }
  }
  // Mark every cell some feasible placement fills (difference array).
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    const prev = j * W1; // row j of fwd: the j blocks before this one
    const next = (j + 1) * W2;
    for (let s = 0; s + len <= L; s++) {
      if (!clearOfEmpty(s, s + len)) continue;
      const leftOk = j === 0 ? fwdT[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwdT[prev + s - 1] === 1;
      if (!leftOk) continue;
      const e = s + len;
      const rightOk = j === k - 1 ? bwdT[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwdT[next + e + 1] === 1;
      if (!rightOk) continue;
      fillMark[s]!++;
      fillMark[e]!--;
    }
  }
  let cover = 0;
  for (let c = 0; c < L; c++) {
    cover += fillMark[c]!;
    const canFill = cover > 0;
    const canEmpty = out[c] === EMPTY;
    if (!canFill && !canEmpty) return false;
    out[c] = canFill && canEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
  }
  return true;
}

// ------------------------------------------------------------- propagation

// Run line deduction to a fixed point. dirtyRow/dirtyCol, when given, say
// which lines may have changed since the last run. Returns 1 solved,
// 0 stuck, -1 contradiction.
function propagate(p: any, grid: Int8Array, dirtyRow?: Uint8Array | null, dirtyCol?: Uint8Array | null): number {
  const W = p.width;
  const H = p.height;
  const rowDirty = dirtyRow ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCol ?? new Uint8Array(W).fill(1);
  for (;;) {
    let anyLine = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      anyLine = true;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        const v = grid[y * W + x]!;
        lineBuf[x] = v;
        if (v === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work.used > work.limit) throw new Timeout();
      if (!deduceLine(lineBuf.subarray(0, W) as Int8Array, p.rows[y], lineOut)) return -1;
      for (let x = 0; x < W; x++) {
        if (lineOut[x] !== lineBuf[x]) {
          grid[y * W + x] = lineOut[x]!;
          colDirty[x] = 1;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      anyLine = true;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        const v = grid[y * W + x]!;
        lineBuf[y] = v;
        if (v === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work.used > work.limit) throw new Timeout();
      if (!deduceLine(lineBuf.subarray(0, H) as Int8Array, p.cols[x], lineOut)) return -1;
      for (let y = 0; y < H; y++) {
        if (lineOut[y] !== lineBuf[y]) {
          grid[y * W + x] = lineOut[y]!;
          rowDirty[y] = 1;
        }
      }
    }
    if (!anyLine) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 0;
  return 1;
}

// ---------------------------------------------------------------- probing

function trialGrid(p: any, grid: Int8Array, cell: number, value: number) {
  const g = grid.slice();
  g[cell] = value;
  const W = p.width;
  const dr = dirtyRowScratch.subarray(0, p.height) as Uint8Array;
  const dc = dirtyColScratch.subarray(0, W) as Uint8Array;
  dr.fill(0);
  dc.fill(0);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  const status = propagate(p, g, dr, dc);
  return { grid: g, status };
}

// Probe unknown cells (most constrained lines first) until a full pass
// changes nothing. Returns propagate()'s status for the resulting grid.
function probeAll(p: any, grid: Int8Array): number {
  let status = propagate(p, grid);
  if (status !== 0) return status;
  const W = p.width;
  const H = p.height;
  for (let pass = 0; pass < 40; pass++) {
    // Order cells by the unknown count of their row and column.
    const rowU = new Int32Array(H);
    const colU = new Int32Array(W);
    const cells: number[] = [];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          rowU[y]!++;
          colU[x]!++;
          cells.push(y * W + x);
        }
      }
    }
    cells.sort((a, b) => {
      const ax = a % W, ay = (a / W) | 0, bx = b % W, by = (b / W) | 0;
      const sa = Math.min(rowU[ay]!, colU[ax]!) * 10000 + rowU[ay]! + colU[ax]!;
      const sb = Math.min(rowU[by]!, colU[bx]!) * 10000 + rowU[by]! + colU[bx]!;
      return sa - sb;
    });
    let changed = false;
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      const a = trialGrid(p, grid, cell, FILLED);
      if (a.status === 1) {
        grid.set(a.grid);
        return 1;
      }
      const b = trialGrid(p, grid, cell, EMPTY);
      if (a.status === -1 && b.status === -1) return -1;
      if (a.status === -1) {
        grid.set(b.grid);
        changed = true;
        if (b.status === 1) return 1;
        continue;
      }
      if (b.status === -1) {
        grid.set(a.grid);
        changed = true;
        if (a.status === 1) return 1;
        continue;
      }
      // Both values survive: keep the cells both trials settle the same way.
      let merged = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
          grid[i] = a.grid[i]!;
          merged = true;
        }
      }
      if (merged) {
        status = propagate(p, grid);
        if (status !== 0) return status;
        changed = true;
      }
    }
    if (!changed) return 0;
  }
  return 0;
}

// ------------------------------------------------------------------ search

function pickBranchCell(p: any, grid: Int8Array): number {
  const W = p.width;
  const H = p.height;
  let best = -1;
  let bestKey = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestKey) {
      bestKey = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestKey) {
      bestKey = n;
      best = first;
    }
  }
  return best;
}

function search(p: any, grid: Int8Array): Int8Array | null {
  const status = probeAll(p, grid);
  if (status === 1) return grid;
  if (status === -1) return null;
  const cell = pickBranchCell(p, grid);
  if (cell < 0) return null;
  for (const value of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = value;
    const r = search(p, g);
    if (r) return r;
  }
  return null;
}

// -------------------------------------------------------------------- main

function main() {
  const ids = readdirSync(INPUT_DIR).sort();
  const jobs = ids.map((id) => {
    const p = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
    return { id, p };
  });
  // Smallest first: bank the easy points before the work budget gets tight.
  jobs.sort((a, b) => a.p.width * a.p.height - b.p.width * b.p.height || (a.id < b.id ? -1 : 1));
  let globalUsed = 0;
  for (const job of jobs) {
    const area = job.p.width * job.p.height;
    const cap = area <= 700 ? 120000 : area <= 1600 ? 180000 : area <= 3200 ? 220000 : 260000;
    work.used = 0;
    work.limit = Math.min(cap, GLOBAL_WORK_BUDGET - globalUsed);
    const grid = new Int8Array(job.p.width * job.p.height);
    let solved: Int8Array | null = null;
    try {
      solved = search(job.p, grid);
    } catch (e) {
      if (!(e instanceof Timeout)) throw e;
    }
    globalUsed += work.used;
    const out = solved ?? grid;
    mkdirSync(join(OUTPUT_DIR, job.id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, job.id, 'solution.txt'), gridToText(job.p, out));
  }
}

main();
