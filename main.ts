// Cube Solver — a fresh two-phase (Kociemba) solver, written for this entry.
// Design: cubie model, coordinate move tables and BFS pruning tables built at
// startup, then an iterative-deepening two-phase search per cube. The search is
// budgeted by fixed node counts only — never the wall clock, never randomness —
// so two runs on the same set write byte-identical answers. A hard per-cube
// node cap keeps the worst case far inside the 60 s set budget even on a slow
// machine; if the cap is hit with no solution, a second, deeper pass runs, and
// a cube that still has no verified solution is answered with an empty move
// string (in format, so the instance stays answered).
//
// The six face turns below are the cube's published move definitions (cubejs /
// Kociemba): corner and edge permutations plus orientation deltas for a
// clockwise quarter turn of each face, U R F D L B. Everything else here —
// coordinates, tables, pruning, search order — is this entry's own code.

const FACES = 'URFDLB';

// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL
// DB FR FL BL BR (0..11).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
// Move number m = face*3 + power: power 0 quarter, 1 half, 2 counter-quarter.
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---- cubie state ---------------------------------------------------------
// A cube is cp/co (8 corners) and ep/eo (12 edges), as Int8Array views.
// Position `to` holds the cubie from `cp[to]`; its orientation grows by co[to].
function newCube() {
  return {
    cp: new Int8Array([0, 1, 2, 3, 4, 5, 6, 7]),
    co: new Int8Array(8),
    ep: new Int8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    eo: new Int8Array(12),
  };
}
function applyBasic(c, b) {
  const cp = new Int8Array(8), co = new Int8Array(8);
  const ep = new Int8Array(12), eo = new Int8Array(12);
  for (let to = 0; to < 8; to++) { const f = b.cp[to]; cp[to] = c.cp[f]; co[to] = (c.co[f] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = b.ep[to]; ep[to] = c.ep[f]; eo[to] = (c.eo[f] + b.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}
function applyMove(c, m) {
  const b = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, b);
  return c;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---- facelet conversion (Kociemba order U,R,F,D,L,B) ----------------------
const FI = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [FI('U', 9), FI('R', 1), FI('F', 3)], [FI('U', 7), FI('F', 1), FI('L', 3)],
  [FI('U', 1), FI('L', 1), FI('B', 3)], [FI('U', 3), FI('B', 1), FI('R', 3)],
  [FI('D', 3), FI('F', 9), FI('R', 7)], [FI('D', 1), FI('L', 9), FI('F', 7)],
  [FI('D', 7), FI('B', 9), FI('L', 7)], [FI('D', 9), FI('R', 9), FI('B', 7)],
];
const EDGE_FACELET = [
  [FI('U', 6), FI('R', 2)], [FI('U', 8), FI('F', 2)], [FI('U', 4), FI('L', 2)], [FI('U', 2), FI('B', 2)],
  [FI('D', 6), FI('R', 8)], [FI('D', 2), FI('F', 8)], [FI('D', 4), FI('L', 8)], [FI('D', 8), FI('B', 8)],
  [FI('F', 6), FI('R', 4)], [FI('F', 4), FI('L', 6)], [FI('B', 6), FI('L', 4)], [FI('B', 4), FI('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = newCube();
  const seenC = new Int8Array(8);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2) { j = k; break; }
    }
    if (j < 0 || seenC[j]) return null;
    seenC[j] = 1;
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Int8Array(12);
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOR[k];
      if (ec[0] === a && ec[1] === b) { j = k; break; }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        const ec = EDGE_COLOR[k];
        if (ec[0] === b && ec[1] === a) { j = k; o = 1; break; }
      }
    }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = 1;
    c.ep[i] = j;
    c.eo[i] = o;
  }
  // Parity check: corner parity must equal edge parity, twist sum 0 mod 3,
  // flip sum 0 mod 2; otherwise the string is not a reachable cube.
  let pc = 0; for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (c.cp[i] > c.cp[j]) pc ^= 1;
  let pe = 0; for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (c.ep[i] > c.ep[j]) pe ^= 1;
  let st = 0; for (let i = 0; i < 8; i++) st += c.co[i];
  let sf = 0; for (let i = 0; i < 12; i++) sf += c.eo[i];
  if (pc !== pe || st % 3 !== 0 || sf % 2 !== 0) return null;
  return c;
}

// ---- combinatorics -------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s = (s * (n - i)) / (i + 1); }
  return s;
}
// Lehmer code of a permutation array (length n, values 0..n-1).
function permIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n, out) {
  const rest = [];
  for (let i = 0; i < n; i++) rest.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    out[i] = rest[q];
    rest.splice(q, 1);
  }
  return out;
}
function twistOf(co) {
  let idx = 0;
  for (let i = 6; i >= 0; i--) idx = idx * 3 + co[i];
  return idx;
}
function twistToCo(idx, out) {
  let sum = 0;
  for (let i = 0; i < 7; i++) { out[i] = idx % 3; idx = (idx / 3) | 0; sum += out[i]; }
  out[7] = (3 - (sum % 3)) % 3;
  return out;
}
function flipOf(eo) {
  let idx = 0;
  for (let i = 10; i >= 0; i--) idx = idx * 2 + eo[i];
  return idx;
}
function flipToEo(idx, out) {
  let sum = 0;
  for (let i = 0; i < 11; i++) { out[i] = idx % 2; idx = (idx / 2) | 0; sum += out[i]; }
  out[11] = sum % 2;
  return out;
}
// FRtoBR: the four slice edges (values 8..11) among the 12 edge positions.
// Index = combination rank of the positions of the eight non-slice edges
// (495) * 24 + Lehmer code of the slice edges' order. The combination rank
// uses rank = sum C(s_i, i+1) over the sorted positions s_0 < ... < s_7, so
// the solved cube (non-slice edges at positions 0..7) has index 0.
function frtobrOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) pos.push(i);
  let comb = 0;
  for (let i = 0; i < 8; i++) comb += cnk(pos[i], i + 1);
  const spos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) spos.push(i);
  const order = [ep[spos[0]] - 8, ep[spos[1]] - 8, ep[spos[2]] - 8, ep[spos[3]] - 8];
  return comb * 24 + permIndex(order, 4);
}
function frtobrToEp(idx, out) {
  const perm = permFromIndex(idx % 24, 4, [0, 0, 0, 0]);
  let rest = (idx / 24) | 0;
  const pos = [0, 0, 0, 0, 0, 0, 0, 0];
  // Invert the combination rank: pick the largest s with C(s, k) <= rest.
  for (let k = 8; k >= 1; k--) {
    let s = k - 1;
    while (cnk(s + 1, k) <= rest) s++;
    pos[k - 1] = s;
    rest -= cnk(s, k);
  }
  for (let i = 0; i < 12; i++) out[i] = -1;
  let v = 0;
  for (let i = 0; i < 12; i++) if (pos.indexOf(i) < 0) out[i] = perm[v++] + 8;
  v = 0;
  for (let i = 0; i < 12; i++) if (out[i] === -1) out[i] = v++;
  return out;
}


// ---- partial permutation coordinates ---------------------------------------
// A partial coordinate tracks only a few pieces (values start..start+n-1) of
// a permutation: index = combRank * n! + lehmer(order), where combRank ranks
// the sorted positions of the tracked pieces and lehmer orders them as they
// appear in position order. The untracked pieces are invisible to the
// coordinate, so its move table is well-defined for every move: how the
// tracked pieces move never depends on where the untracked ones are.
// The edge coordinate over 12 positions is only below 20160 while the six
// tracked edges stay inside the eight UD positions — inside the subgroup —
// which is exactly where phase 2 uses it.
function partCoordGet(perm, start, n) {
  const pos = [];
  for (let j = 0; j < perm.length; j++) if (perm[j] >= start && perm[j] < start + n) pos.push(j);
  let a = 0;
  for (let i = 0; i < n; i++) a += cnk(pos[i], i + 1);
  const order = new Int8Array(n);
  for (let i = 0; i < n; i++) order[i] = perm[pos[i]] - start;
  return a * FACT[n] + permIndex(order, n);
}
function partCoordSet(idx, start, n, out) {
  const b = idx % FACT[n];
  let rest = (idx / FACT[n]) | 0;
  const pos = new Int8Array(n);
  for (let k = n; k >= 1; k--) {
    let s = k - 1;
    while (cnk(s + 1, k) <= rest) s++;
    pos[k - 1] = s;
    rest -= cnk(s, k);
  }
  const order = permFromIndex(b, n, new Int8Array(n));
  for (let i = 0; i < out.length; i++) out[i] = -1;
  for (let i = 0; i < n; i++) out[pos[i]] = start + order[i];
  return out;
}
// Fill the -1 slots of a partial permutation with the remaining values in
// ascending order, so the array is a complete permutation again.
function partCoordComplete(perm, start, n) {
  const used = new Int8Array(perm.length);
  for (let i = 0; i < perm.length; i++) if (perm[i] >= 0) used[perm[i]] = 1;
  let v = 0;
  for (let i = 0; i < perm.length; i++) {
    if (perm[i] === -1) { while (used[v]) v++; perm[i] = v; used[v] = 1; }
  }
  return perm;
}

// ---- move tables ---------------------------------------------------------
// All tables are built once at startup by decoding a coordinate, applying a
// basic face turn to the cubie state, and re-encoding. Move m = face*3+power.
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_FRTOBR = 11880;
const N_URF = 20160, N_URD = 20160;
const ALL18 = [];
for (let m = 0; m < 18; m++) ALL18.push(m);
// Phase-2 moves: U,D in all powers; R,L,F,B half turns only.
const MOVES2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

const T = {};
function buildMoveTables() {
  // Twist: apply each move to (identity cp, co) and re-encode the twist.
  const twistM = new Int16Array(N_TWIST * 18);
  const co = new Int8Array(8), cp = new Int8Array(8);
  const co2 = new Int8Array(8), cp2 = new Int8Array(8);
  for (let idx = 0; idx < N_TWIST; idx++) {
    twistToCo(idx, co);
    for (let i = 0; i < 8; i++) cp[i] = i;
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      for (let i = 0; i < 8; i++) { cp2[i] = cp[i]; co2[i] = co[i]; }
      for (let k = 0; k < times; k++) {
        for (let to = 0; to < 8; to++) { const f = b.cp[to]; cp2[to] = cp[f]; co2[to] = (co[f] + b.co[to]) % 3; }
        for (let i = 0; i < 8; i++) { cp[i] = cp2[i]; co[i] = co2[i]; }
      }
      twistM[idx * 18 + m] = twistOf(co);
      twistToCo(idx, co);
      for (let i = 0; i < 8; i++) cp[i] = i;
    }
  }
  T.twist = twistM;

  // Flip: same idea on the edge orientation.
  const flipM = new Int16Array(N_FLIP * 18);
  const eo = new Int8Array(12), ep = new Int8Array(12);
  const eo2 = new Int8Array(12), ep2 = new Int8Array(12);
  for (let idx = 0; idx < N_FLIP; idx++) {
    flipToEo(idx, eo);
    for (let i = 0; i < 12; i++) ep[i] = i;
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      for (let i = 0; i < 12; i++) { ep2[i] = ep[i]; eo2[i] = eo[i]; }
      for (let k = 0; k < times; k++) {
        for (let to = 0; to < 12; to++) { const f = b.ep[to]; ep2[to] = ep[f]; eo2[to] = (eo[f] + b.eo[to]) % 2; }
        for (let i = 0; i < 12; i++) { ep[i] = ep2[i]; eo[i] = eo2[i]; }
      }
      flipM[idx * 18 + m] = flipOf(eo);
      flipToEo(idx, eo);
      for (let i = 0; i < 12; i++) ep[i] = i;
    }
  }
  T.flip = flipM;

  // FRtoBR: decode to an edge placement, apply the move, re-encode.
  const frtobrM = new Int16Array(N_FRTOBR * 18);
  const epa = new Int8Array(12), epb = new Int8Array(12);
  for (let idx = 0; idx < N_FRTOBR; idx++) {
    frtobrToEp(idx, epa);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      for (let i = 0; i < 12; i++) epb[i] = epa[i];
      for (let k = 0; k < times; k++) {
        for (let to = 0; to < 12; to++) epb[to] = epa[b.ep[to]];
        for (let i = 0; i < 12; i++) epa[i] = epb[i];
      }
      frtobrM[idx * 18 + m] = frtobrOf(epa);
      frtobrToEp(idx, epa);
    }
  }
  T.frtobr = frtobrM;

  // URFtoDLF, parity-folded: the six corners 0..5 as a partial coordinate
  // (20160 values). Valid for every state and every move.
  const urfM = new Uint16Array(20160 * 18);
  {
    const cpa = new Int8Array(8), cpb = new Int8Array(8);
    for (let idx = 0; idx < 20160; idx++) {
      partCoordSet(idx, 0, 6, cpa);
      partCoordComplete(cpa, 0, 6);
      for (let m = 0; m < 18; m++) {
        const b = BASIC[(m / 3) | 0];
        const times = (m % 3) + 1;
        for (let i = 0; i < 8; i++) cpb[i] = cpa[i];
        for (let t = 0; t < times; t++) {
          for (let to = 0; to < 8; to++) cpb[to] = cpa[b.cp[to]];
          for (let i = 0; i < 8; i++) cpa[i] = cpb[i];
        }
        urfM[idx * 18 + m] = partCoordGet(cpa, 0, 6);
        partCoordSet(idx, 0, 6, cpa);
        partCoordComplete(cpa, 0, 6);
      }
    }
  }
  T.urf = urfM;

  // URtoUL / UBtoDF: the three edges 0..2 and 3..5 as partial coordinates
  // (1320 values each). Valid for every state and every move; they are what
  // phase 1 tracks, and they merge into URtoDF at a subgroup leaf.
  const urtoulM = new Uint16Array(1320 * 18);
  const ubtodfM = new Uint16Array(1320 * 18);
  {
    const epa = new Int8Array(12), epb = new Int8Array(12);
    for (let idx = 0; idx < 1320; idx++) {
      for (const [table, start] of [[urtoulM, 0], [ubtodfM, 3]]) {
        partCoordSet(idx, start, 3, epa);
        partCoordComplete(epa, start, 3);
        for (let m = 0; m < 18; m++) {
          const b = BASIC[(m / 3) | 0];
          const times = (m % 3) + 1;
          for (let i = 0; i < 12; i++) epb[i] = epa[i];
          for (let t = 0; t < times; t++) {
            for (let to = 0; to < 12; to++) epb[to] = epa[b.ep[to]];
            for (let i = 0; i < 12; i++) epa[i] = epb[i];
          }
          table[idx * 18 + m] = partCoordGet(epa, start, 3);
          partCoordSet(idx, start, 3, epa);
          partCoordComplete(epa, start, 3);
        }
      }
    }
  }
  T.urtoul = urtoulM;
  T.ubtodf = ubtodfM;

  // URtoDF, parity-folded: the six edges 0..5 as a partial coordinate (20160
  // values, only inside the subgroup). Built for the ten phase-2 moves only.
  const urdM = new Uint16Array(20160 * 18);
  {
    const epa = new Int8Array(12), epb = new Int8Array(12);
    for (let idx = 0; idx < 20160; idx++) {
      partCoordSet(idx, 0, 6, epa);
      partCoordComplete(epa, 0, 6);
      for (let k = 0; k < MOVES2.length; k++) {
        const m = MOVES2[k];
        const b = BASIC[(m / 3) | 0];
        const times = (m % 3) + 1;
        for (let i = 0; i < 12; i++) epb[i] = epa[i];
        for (let t = 0; t < times; t++) {
          for (let to = 0; to < 12; to++) epb[to] = epa[b.ep[to]];
          for (let i = 0; i < 12; i++) epa[i] = epb[i];
        }
        urdM[idx * 18 + m] = partCoordGet(epa, 0, 6);
        partCoordSet(idx, 0, 6, epa);
        partCoordComplete(epa, 0, 6);
      }
    }
  }
  T.urd = urdM;

  // Merge: (urtoul, ubtodf) -> URtoDF, for subgroup states (both under 336).
  // -1 where the two partial coordinates disagree on a position.
  const merge = new Int32Array(336 * 336);
  {
    const a = new Int8Array(12), b = new Int8Array(12);
    for (let x = 0; x < 336; x++) {
      for (let y = 0; y < 336; y++) {
        partCoordSet(x, 0, 3, a);
        partCoordSet(y, 3, 3, b);
        let v = 0;
        for (let i = 0; i < 12; i++) {
          if (a[i] !== -1) {
            if (b[i] !== -1) { v = -1; break; }
            b[i] = a[i];
          }
        }
        merge[x * 336 + y] = v === -1 ? -1 : partCoordGet(b, 0, 6);
      }
    }
  }
  T.merge = merge;

  // Slice-only move table: the combination part of FRtoBR (which four edge
  // positions hold slice edges), and the slice-edge permutation part used
  // inside phase 2, both read off the full FRtoBR table.
  const sliceM = new Int16Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) sliceM[s * 18 + m] = (frtobrM[s * 24 * 18 + m] / 24) | 0;
  }
  T.sliceM = sliceM;
  const slice24M = new Int16Array(24 * 18);
  for (let p = 0; p < 24; p++) {
    for (let m = 0; m < 18; m++) slice24M[p * 18 + m] = frtobrM[p * 18 + m];
  }
  T.slice24M = slice24M;
}

// ---- pruning tables ------------------------------------------------------
// BFS distances over combined coordinates. Phase 1: (slice, flip) and
// (slice, twist); phase 2: (slice24, urftodlf, parity) and (slice24, urtodf,
// parity), where slice24 is the permutation of the four slice edges (0..23)
// inside the subgroup and parity is the permutation parity (a quarter turn
// flips it, a half turn leaves it). Values are exact minimum move counts for
// that coordinate tuple, so the max of the two tables is an admissible lower
// bound for the search. The parity dimension makes the phase-2 tables
// strictly stronger than parity-blind ones: a state whose corner parity is
// wrong cannot be scored as close as one whose parity is right.
function buildPrune(size, coordSize, sliceMove, coordMove, moves) {
  const dist = new Uint8Array(size);
  dist.fill(255);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    const slice = (cur / coordSize) | 0;
    const coord = cur % coordSize;
    const sBase = slice * 18;
    const cBase = coord * 18;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const nidx = sliceMove[sBase + m] * coordSize + coordMove[cBase + m];
      if (dist[nidx] === 255) { dist[nidx] = d + 1; queue[tail++] = nidx; }
    }
  }
  return dist;
}
// Parity-aware phase-2 pruning table: index (coord*24 + s24)*2 + parity.
function buildPruneParity(coordSize, coordMove, moves) {
  const size = coordSize * 24 * 2;
  const dist = new Uint8Array(size);
  dist.fill(255);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    const coord = (cur / 48) | 0;
    const rem = cur % 48;
    const s24 = (rem / 2) | 0;
    const parity = rem % 2;
    const sBase = s24 * 18;
    const cBase = coord * 18;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const nidx = (coordMove[cBase + m] * 24 + T.slice24M[sBase + m]) * 2 + (parity ^ ((m % 3 === 1) ? 0 : 1));
      if (dist[nidx] === 255) { dist[nidx] = d + 1; queue[tail++] = nidx; }
    }
  }
  return dist;
}
function buildPruneTables() {
  T.sliceFlip = buildPrune(N_SLICE * N_FLIP, N_FLIP, T.sliceM, T.flip, ALL18);
  T.sliceTwist = buildPrune(N_SLICE * N_TWIST, N_TWIST, T.sliceM, T.twist, ALL18);
  T.sliceUrfParity = buildPruneParity(N_URF, T.urf, MOVES2);
  T.sliceUrtodfParity = buildPruneParity(N_URD, T.urd, MOVES2);
}

// Moves allowed after a move of face `last` (6 = none yet): no face twice
// running, and opposite faces only in the order U D, R L, F B (a D after a U
// is the same state as a U after a D, so one order suffices and the other
// only duplicates the tree). Phase 1 uses all 18 moves; phase 2 the ten
// subgroup moves.
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  const n1 = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) n1.push(face * 3 + p);
    }
  }
  NEXT1.push(n1);
  NEXT2.push(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));
}

// ---- search --------------------------------------------------------------
// Phase 1: depth-first search to a subgroup state (flip = twist = slice = 0),
// by increasing phase-1 depth. The phase-2 coordinates are tracked through
// phase 1 with tables (URFtoDLF directly; URtoDF via the URtoUL/UBtoDF merge
// at the leaf), so no cubie replay is needed at a leaf. Every subgroup state
// reached at the target depth gets a phase-2 try, except one reached by a
// phase-2 move itself: that state was already in the subgroup a move earlier,
// so it was already tried at the shorter depth (the distance bound is
// 1-Lipschitz along any path, so the shorter prefix was enumerated when its
// depth came round).
// Phase 2: exact-depth search inside the subgroup with the parity-aware
// pruning tables. The search keeps the best solution found and stops as soon
// as it is `stopLen` or shorter, so cubes that solve quickly never pay for a
// chase after a shorter answer. `budget` counts every search node visited in
// either phase; hitting it ends the search with whatever best was found.
// Moves are tried in fixed face order in both phases: no per-node sorting,
// which keeps the per-node cost to a few table lookups.
const IN_MOVES2 = new Int8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

function solveCube(cube, budget, maxTotal, stopLen) {
  const flip0 = flipOf(cube.eo);
  const twist0 = twistOf(cube.co);
  const frtobr0 = frtobrOf(cube.ep);
  const urf0 = partCoordGet(cube.cp, 0, 6);
  const urtoul0 = partCoordGet(cube.ep, 0, 3);
  const ubtodf0 = partCoordGet(cube.ep, 3, 3);
  let parity0 = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (cube.cp[i] > cube.cp[j]) parity0 ^= 1;
  const dist1 = (flip, twist, slice) => {
    const a = T.sliceFlip[slice * N_FLIP + flip];
    const b = T.sliceTwist[slice * N_TWIST + twist];
    return a > b ? a : b;
  };
  const dist2 = (s24, urd, urf, parity) => {
    const a = T.sliceUrfParity[(urf * 24 + s24) * 2 + parity];
    const b = T.sliceUrtodfParity[(urd * 24 + s24) * 2 + parity];
    return a > b ? a : b;
  };

  const path = new Int8Array(32);
  let spent = 0;
  let stop = false;
  let best = null;
  let bestLen = maxTotal + 1;
  let p1nodes = 0, p2nodes = 0, p2calls = 0, p2leaves = 0;

  function phase2(depth, end, s24, urd, urf, parity, last) {
    if (++spent > budget) { stop = true; return false; }
    p2nodes++;
    if (depth === end) return s24 === 0 && urd === 0 && urf === 0;
    if (dist2(s24, urd, urf, parity) > end - depth) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, end,
        T.slice24M[s24 * 18 + m], T.urd[urd * 18 + m], T.urf[urf * 18 + m],
        parity ^ ((m % 3 === 1) ? 0 : 1), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function phase1(depth, d1, flip, twist, frtobr, urf, urtoul, ubtodf, parity, last) {
    if (stop) return;
    if (++spent > budget) { stop = true; return; }
    p1nodes++;
    const slice = (frtobr / 24) | 0;
    if (depth === d1) {
      if (flip === 0 && twist === 0 && slice === 0 && depth > 0
        && !IN_MOVES2[path[depth - 1]]) {
        p2leaves++;
        p2calls++;
        const urd = T.merge[urtoul * 336 + ubtodf];
        if (urd >= 0) {
          const s24 = frtobr % 24;
          const d2min = dist2(s24, urd, urf, parity);
          const plast = (path[depth - 1] / 3) | 0;
          for (let d2 = d2min; depth + d2 < bestLen; d2++) {
            if (phase2(depth, depth + d2, s24, urd, urf, parity, plast)) {
              best = Array.from(path.subarray(0, depth + d2));
              bestLen = depth + d2;
              return;
            }
            if (stop) return;
          }
        }
      }
      return;
    }
    if (dist1(flip, twist, slice) > d1 - depth) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, d1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.frtobr[frtobr * 18 + m],
        T.urf[urf * 18 + m], T.urtoul[urtoul * 18 + m], T.ubtodf[ubtodf * 18 + m],
        parity ^ ((m % 3 === 1) ? 0 : 1), (m / 3) | 0);
      if (stop || bestLen <= stopLen) return;
    }
  }

  // Already in the subgroup: phase 2 straight from the root.
  if (flip0 === 0 && twist0 === 0 && (frtobr0 / 24 | 0) === 0) {
    p2calls++;
    const urd = T.merge[urtoul0 * 336 + ubtodf0];
    if (urd >= 0) {
      const s24 = frtobr0 % 24;
      const d2min = dist2(s24, urd, urf0, parity0);
      for (let d2 = d2min; d2 < bestLen; d2++) {
        if (phase2(0, d2, s24, urd, urf0, parity0, 6)) {
          best = Array.from(path.subarray(0, d2));
          bestLen = d2;
          break;
        }
        if (stop) break;
      }
    }
  }
  const lb1 = dist1(flip0, twist0, (frtobr0 / 24) | 0);
  for (let d1 = lb1; d1 <= 12 && !stop && bestLen > stopLen; d1++) {
    phase1(0, d1, flip0, twist0, frtobr0, urf0, urtoul0, ubtodf0, parity0, 6);
  }
  return { moves: best, nodes: spent, stopped: stop, p1nodes, p2nodes, p2calls, p2leaves };
}

// Second pass with a larger budget and depth cap, for cubes the first pass
// could not solve at all. Same search, looser limits.
function solveCubeDeep(cube) {
  return solveCube(cube, 3000000, 24, 21);
}

// ---- orientations --------------------------------------------------------
// Whole-cube rotations, computed from the cube's 3D geometry (each a bijection
// of the 54 facelets, of order 4; rotating a move commutes with the move's
// face map, verified by replay). Orientation A rolls the cube right, so the
// two-phase subgroup is built on the R/L axis instead of U/D; orientation B
// tips it forward, so the subgroup is built on F/B. Solving the same cube
// under three axes finds shorter solutions than one axis alone, for the same
// node budget, because a short solution's phase-1 prefix is short on some
// axis. pi[i] is the destination of the facelet at i; faceMap[f] is the face
// the old face f moves to.
const ROTATIONS = [
  { pi: [11,14,17,10,13,16,9,12,15,29,32,35,28,31,34,27,30,33,20,23,26,19,22,25,18,21,24,38,41,44,37,40,43,36,39,42,2,5,8,1,4,7,0,3,6,51,48,45,52,49,46,53,50,47], faceMap: [1,3,2,4,0,5] },
  { pi: [18,19,20,21,22,23,24,25,26,15,12,9,16,13,10,17,14,11,27,28,29,30,31,32,33,34,35,53,52,51,50,49,48,47,46,45,38,41,44,37,40,43,36,39,42,8,7,6,5,4,3,2,1,0], faceMap: [2,1,3,5,4,0] },
];
// Rotate a facelet string into another orientation and relabel its faces so
// the centres read U,R,F,D,L,B again: newS[j] is the relabelled letter of
// the facelet that moves to j.
function rotateFacelets(s, rot) {
  const inv = new Array(54);
  for (let i = 0; i < 54; i++) inv[rot.pi[i]] = i;
  let out = '';
  for (let j = 0; j < 54; j++) out += FACES[rot.faceMap[FACES.indexOf(s[inv[j]])]];
  return out;
}

// ---- entry point ---------------------------------------------------------
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Fixed work budgets (node counts, never wall-clock time), so two runs on
// the same set write byte-identical answers. Each cube is solved under three
// orientations, each with its own budget: accept the first solution of at
// most 22 moves (fast — the house baseline's territory), then keep improving
// it toward 18 within the same budget. The budgets cap the worst case far
// inside the 60 s set budget even on a slow machine, and the first solution
// is never lost if improvement runs out.
const ORIENT_BUDGET = 1000000;
const STOP_LEN = 18;
const MAX_TOTAL = 22;

buildMoveTables();
buildPruneTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  let moves = [];
  if (cube) {
    // Solve under three orientations, keeping the shortest verified solution.
    // Each orientation gets its own fixed node budget; the loop stops as
    // soon as a solution of STOP_LEN or shorter is found.
    let best = null;
    let bestLen = 99;
    const attempts = [{ cube, inv: null }];
    for (const rot of ROTATIONS) {
      const inv = new Array(6);
      for (let f = 0; f < 6; f++) inv[rot.faceMap[f]] = f;
      const rc = fromFacelets(rotateFacelets(facelets, rot));
      if (rc) attempts.push({ cube: rc, inv });
    }
    for (const att of attempts) {
      const res = solveCube(att.cube, ORIENT_BUDGET, MAX_TOTAL, STOP_LEN);
      if (process.env.MAKEFUN_DEBUG) console.error(id, 'orient nodes=' + res.nodes + ' len=' + (res.moves ? res.moves.length : -1));
      if (!res.moves) continue;
      let cand = res.moves;
      if (att.inv) cand = cand.map((m) => att.inv[(m / 3) | 0] * 3 + (m % 3));
      // Verify by replaying the moves on the original cube; never write an
      // unverified answer.
      const check = newCube();
      check.cp.set(cube.cp); check.co.set(cube.co);
      check.ep.set(cube.ep); check.eo.set(cube.eo);
      for (const m of cand) applyMove(check, m);
      if (isSolved(check) && cand.length < bestLen) { best = cand; bestLen = cand.length; }
      if (bestLen <= STOP_LEN) break;
    }
    // No orientation solved it within budget: one deeper pass on the plain
    // orientation, then answer empty (in format) rather than unverified.
    if (!best) {
      const res = solveCubeDeep(cube);
      if (res.moves) {
        const check = newCube();
        check.cp.set(cube.cp); check.co.set(cube.co);
        check.ep.set(cube.ep); check.eo.set(cube.eo);
        for (const m of res.moves) applyMove(check, m);
        if (isSolved(check)) best = res.moves;
      }
    }
    if (best) moves = best;
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
