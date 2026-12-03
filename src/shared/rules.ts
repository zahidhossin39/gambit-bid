/**
 * Gambit Bid: core rules engine.
 *
 * Pure, dependency-free and JSON-serialisable, so the browser, the AI worker
 * and the Node server all run exactly the same rules.
 *
 * Round flow:
 *   1. BID  - both players secretly bid energy. Higher bid moves first and pays
 *             its bid to the other player (energy is zero-sum, total = 10).
 *             Ties go to the Edge holder, and the Edge then passes over.
 *   2. MOVE - winner moves, then the other player moves.
 *   Winning a bid right after you moved last gives you a double move.
 * Capture the enemy Core to win.
 */

export type Side = 0 | 1;
export type Kind = 1 | 2 | 3 | 4 | 5 | 6;

export const CORE = 1;
export const LANCER = 2;
export const ARC = 3;
export const LEAPER = 4;
export const SPARK = 5;
export const NOVA = 6;

export const SIZE = 7;
export const CELLS = SIZE * SIZE;
export const START_ENERGY = 5;
export const MAX_ROUNDS = 50;
/** Max slide distance for Lancer, Arc and Nova. */
export const RANGE = 3;

/** Material value by kind (Core is priceless, handled separately). */
export const VALUE: readonly number[] = [0, 0, 4, 3, 4, 1, 7];
export const KIND_NAME = ['', 'Core', 'Lancer', 'Arc', 'Leaper', 'Spark', 'Nova'] as const;
export const SIDE_NAME = ['Aurora', 'Ember'] as const;

export const other = (s: Side): Side => (s === 0 ? 1 : 0);
export const idx = (x: number, y: number): number => y * SIZE + x;
export const colOf = (i: number): number => i % SIZE;
export const rowOf = (i: number): number => (i / SIZE) | 0;
/** Row where a side's Sparks promote. Aurora (0) plays upward. */
export const promoRow = (s: Side): number => (s === 0 ? 0 : SIZE - 1);

export interface Piece {
  id: number;
  kind: Kind;
  side: Side;
}

export interface Move {
  from: number;
  to: number;
}

export type Phase = 'bid' | 'move' | 'over';
export type EndReason = 'core' | 'resign' | 'timeout' | 'abandon' | 'rounds';

export interface GameState {
  board: (Piece | null)[];
  energy: [number, number];
  /** Holder of the tie-break token. */
  edge: Side;
  round: number;
  phase: Phase;
  /** Move order for the current round: [first, second]. */
  order: [Side, Side];
  /** Index into `order` of the side to move (0 or 1). */
  step: number;
  /** Last revealed bids. */
  bids: [number, number] | null;
  lastMove: Move | null;
  /** Side that made the most recent real move (passes don't count). */
  lastMover: Side | null;
  /** Kinds captured BY each side. */
  captured: [Kind[], Kind[]];
  /** -1 = draw. */
  winner: Side | -1 | null;
  reason: EndReason | null;
  stats: { bidsWon: [number, number]; doubles: [number, number]; spent: [number, number] };
}

export type GameEvent =
  | { type: 'reveal'; bids: [number, number]; winner: Side; tie: boolean; double: boolean; paid: number; edge: Side }
  | {
      type: 'move';
      side: Side;
      from: number;
      to: number;
      pieceId: number;
      captured: Kind | null;
      capturedId: number | null;
      promoted: boolean;
    }
  | { type: 'pass'; side: Side }
  | { type: 'round'; round: number }
  | { type: 'over'; winner: Side | -1; reason: EndReason };

export interface Result {
  state: GameState;
  events: GameEvent[];
}

/* ------------------------------------------------------------------ */
/* Compact cell encoding used for move generation and AI search.        */
/* Aurora pieces are +kind, Ember pieces are -kind, empty is 0.         */
/* ------------------------------------------------------------------ */

export type Cells = { [i: number]: number; readonly length: number };

export function toCells(board: readonly (Piece | null)[]): Int8Array {
  const c = new Int8Array(CELLS);
  for (let i = 0; i < CELLS; i++) {
    const p = board[i];
    if (p) c[i] = p.side === 0 ? p.kind : -p.kind;
  }
  return c;
}

const ORTHO = [1, 0, -1, 0, 0, 1, 0, -1];
const DIAG = [1, 1, 1, -1, -1, 1, -1, -1];
const ALL8 = [...ORTHO, ...DIAG];
/** Every offset at exactly Chebyshev distance 2: the Leaper's jump ring. */
const RING2: number[] = [];
for (let dy = -2; dy <= 2; dy++) {
  for (let dx = -2; dx <= 2; dx++) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) === 2) RING2.push(dx, dy);
  }
}

function slide(cells: Cells, x: number, y: number, pos: boolean, dirs: number[], range: number, out: number[]): void {
  for (let d = 0; d < dirs.length; d += 2) {
    const dx = dirs[d];
    const dy = dirs[d + 1];
    let tx = x;
    let ty = y;
    for (let k = 0; k < range; k++) {
      tx += dx;
      ty += dy;
      if (tx < 0 || ty < 0 || tx >= SIZE || ty >= SIZE) break;
      const t = ty * SIZE + tx;
      const v = cells[t];
      if (v === 0) {
        out.push(t);
        continue;
      }
      if (v > 0 !== pos) out.push(t);
      break;
    }
  }
}

/** All destination squares for the piece on `from` (captures included). */
export function targets(cells: Cells, from: number, out: number[] = []): number[] {
  const c = cells[from];
  if (!c) return out;
  const pos = c > 0;
  const kind = pos ? c : -c;
  const x = from % SIZE;
  const y = (from / SIZE) | 0;
  switch (kind) {
    case CORE:
      slide(cells, x, y, pos, ALL8, 1, out);
      break;
    case LANCER:
      slide(cells, x, y, pos, ORTHO, RANGE, out);
      break;
    case ARC:
      slide(cells, x, y, pos, DIAG, RANGE, out);
      break;
    case NOVA:
      slide(cells, x, y, pos, ALL8, RANGE, out);
      break;
    case LEAPER:
      for (let d = 0; d < RING2.length; d += 2) {
        const tx = x + RING2[d];
        const ty = y + RING2[d + 1];
        if (tx < 0 || ty < 0 || tx >= SIZE || ty >= SIZE) continue;
        const t = ty * SIZE + tx;
        const v = cells[t];
        if (v === 0 || v > 0 !== pos) out.push(t);
      }
      break;
    case SPARK: {
      const ty = y + (pos ? -1 : 1);
      if (ty < 0 || ty >= SIZE) break;
      for (let dx = -1; dx <= 1; dx++) {
        const tx = x + dx;
        if (tx < 0 || tx >= SIZE) continue;
        const t = ty * SIZE + tx;
        const v = cells[t];
        if (v === 0 || v > 0 !== pos) out.push(t);
      }
      break;
    }
  }
  return out;
}

/** All moves for a side, packed as (from << 6) | to. */
export function genMoves(cells: Cells, side: Side): number[] {
  const out: number[] = [];
  const tmp: number[] = [];
  const pos = side === 0;
  for (let i = 0; i < CELLS; i++) {
    const c = cells[i];
    if (!c || c > 0 !== pos) continue;
    tmp.length = 0;
    targets(cells, i, tmp);
    for (let k = 0; k < tmp.length; k++) out.push((i << 6) | tmp[k]);
  }
  return out;
}

/** Squares attacked by `side` (1 = attacked). */
export function attackMap(cells: Cells, side: Side): Uint8Array {
  const a = new Uint8Array(CELLS);
  const tmp: number[] = [];
  const pos = side === 0;
  for (let i = 0; i < CELLS; i++) {
    const c = cells[i];
    if (!c || c > 0 !== pos) continue;
    tmp.length = 0;
    targets(cells, i, tmp);
    for (let k = 0; k < tmp.length; k++) a[tmp[k]] = 1;
  }
  return a;
}

export function findCore(cells: Cells, side: Side): number {
  const code = side === 0 ? CORE : -CORE;
  for (let i = 0; i < CELLS; i++) if (cells[i] === code) return i;
  return -1;
}

/* ------------------------------------------------------------------ */
/* Game state                                                           */
/* ------------------------------------------------------------------ */

const BACK_ROW: Kind[] = [LANCER, ARC, LEAPER, CORE, LEAPER, ARC, LANCER];

export function newGame(edge: Side = 0): GameState {
  const board: (Piece | null)[] = new Array(CELLS).fill(null);
  let id = 1;
  for (let x = 0; x < SIZE; x++) {
    board[idx(x, 0)] = { id: id++, kind: BACK_ROW[x], side: 1 };
    board[idx(x, SIZE - 1)] = { id: id++, kind: BACK_ROW[x], side: 0 };
  }
  for (let x = 1; x < SIZE - 1; x++) {
    board[idx(x, 1)] = { id: id++, kind: SPARK, side: 1 };
    board[idx(x, SIZE - 2)] = { id: id++, kind: SPARK, side: 0 };
  }
  return {
    board,
    energy: [START_ENERGY, START_ENERGY],
    edge,
    round: 1,
    phase: 'bid',
    order: [0, 1],
    step: 0,
    bids: null,
    lastMove: null,
    lastMover: null,
    captured: [[], []],
    winner: null,
    reason: null,
    stats: { bidsWon: [0, 0], doubles: [0, 0], spent: [0, 0] },
  };
}

export function clone(s: GameState): GameState {
  return structuredClone(s);
}

/** Side to move, or null outside the move phase. */
export function mover(s: GameState): Side | null {
  return s.phase === 'move' ? s.order[s.step] : null;
}

export function hasMoves(board: readonly (Piece | null)[], side: Side): boolean {
  return genMoves(toCells(board), side).length > 0;
}

export function legalMoves(s: GameState, side: Side): Move[] {
  return genMoves(toCells(s.board), side).map((m) => ({ from: m >> 6, to: m & 63 }));
}

export function material(board: readonly (Piece | null)[], side: Side): number {
  let m = 0;
  for (const p of board) if (p && p.side === side) m += VALUE[p.kind];
  return m;
}

export function sanitizeBid(b: unknown, max: number): number {
  const n = typeof b === 'number' && Number.isFinite(b) ? Math.floor(b) : 0;
  return Math.max(0, Math.min(max, n));
}

function finish(s: GameState, events: GameEvent[], winner: Side | -1, reason: EndReason): void {
  s.phase = 'over';
  s.winner = winner;
  s.reason = reason;
  events.push({ type: 'over', winner, reason });
}

function finishByMaterial(s: GameState, events: GameEvent[]): void {
  const a = material(s.board, 0);
  const b = material(s.board, 1);
  finish(s, events, a > b ? 0 : b > a ? 1 : -1, 'rounds');
}

/** Moves to the next mover / next round, auto-passing sides with no legal moves. */
function advance(s: GameState, events: GameEvent[]): void {
  for (;;) {
    s.step++;
    if (s.step >= 2) {
      if (s.round >= MAX_ROUNDS) {
        finishByMaterial(s, events);
        return;
      }
      s.round++;
      s.step = 0;
      s.phase = 'bid';
      events.push({ type: 'round', round: s.round });
      return;
    }
    const m = s.order[s.step];
    if (hasMoves(s.board, m)) return;
    events.push({ type: 'pass', side: m });
  }
}

/** Reveal both secret bids and start the move phase. */
export function resolveBids(s0: GameState, bids: [number, number]): Result {
  if (s0.phase !== 'bid') throw new Error('Not in bid phase');
  const b0 = sanitizeBid(bids[0], s0.energy[0]);
  const b1 = sanitizeBid(bids[1], s0.energy[1]);
  const s = clone(s0);
  const events: GameEvent[] = [];
  let winner: Side;
  let tie = false;
  if (b0 > b1) winner = 0;
  else if (b1 > b0) winner = 1;
  else {
    winner = s.edge;
    tie = true;
    s.edge = other(winner);
  }
  const paid = winner === 0 ? b0 : b1;
  const loser = other(winner);
  s.energy[winner] -= paid;
  s.energy[loser] += paid;
  const double = s.lastMover === winner;
  s.bids = [b0, b1];
  s.order = [winner, loser];
  s.step = 0;
  s.phase = 'move';
  s.stats.bidsWon[winner]++;
  s.stats.spent[winner] += paid;
  if (double) s.stats.doubles[winner]++;
  events.push({ type: 'reveal', bids: [b0, b1], winner, tie, double, paid, edge: s.edge });
  if (!hasMoves(s.board, winner)) {
    events.push({ type: 'pass', side: winner });
    s.step = 0;
    advance(s, events);
  }
  return { state: s, events };
}

/** Throws on illegal input. */
export function applyMove(s0: GameState, side: Side, from: number, to: number): Result {
  if (s0.phase !== 'move') throw new Error('Not in move phase');
  if (s0.order[s0.step] !== side) throw new Error('Not your turn');
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= CELLS || to >= CELLS) {
    throw new Error('Bad square');
  }
  const p = s0.board[from];
  if (!p || p.side !== side) throw new Error('No piece of yours there');
  if (!targets(toCells(s0.board), from).includes(to)) throw new Error('Illegal move');

  const s = clone(s0);
  const events: GameEvent[] = [];
  const piece = s.board[from]!;
  const victim = s.board[to];
  s.board[to] = piece;
  s.board[from] = null;
  let promoted = false;
  if (piece.kind === SPARK && rowOf(to) === promoRow(side)) {
    piece.kind = NOVA;
    promoted = true;
  }
  if (victim) s.captured[side].push(victim.kind);
  s.lastMove = { from, to };
  s.lastMover = side;
  events.push({
    type: 'move',
    side,
    from,
    to,
    pieceId: piece.id,
    captured: victim ? victim.kind : null,
    capturedId: victim ? victim.id : null,
    promoted,
  });
  if (victim && victim.kind === CORE) {
    finish(s, events, side, 'core');
    return { state: s, events };
  }
  advance(s, events);
  return { state: s, events };
}

/** Resignation, timeout or abandonment. */
export function endGame(s0: GameState, winner: Side | -1, reason: EndReason): Result {
  if (s0.phase === 'over') return { state: s0, events: [] };
  const s = clone(s0);
  const events: GameEvent[] = [];
  finish(s, events, winner, reason);
  return { state: s, events };
}

export function randomMove(s: GameState, side: Side, rnd: () => number = Math.random): Move | null {
  const moves = legalMoves(s, side);
  return moves.length ? moves[Math.floor(rnd() * moves.length)] : null;
}
