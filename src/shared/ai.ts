/**
 * Gambit Bid bot.
 *
 * Moves: alpha-beta negamax with a capture-only quiescence search, run on the
 * compact Int8Array board with make/unmake, so there is no allocation per node.
 *
 * Bids: compare the position if we move first against the position if the
 * opponent moves first. The gap is the value of tempo this round. Energy is
 * zero-sum (the winner pays the loser), so paying b costs us 2*b in relative
 * energy. Hard bots also guess the opponent's bid and try to beat it cheaply.
 */
import {
  CELLS,
  CORE,
  SIZE,
  SPARK,
  NOVA,
  VALUE,
  genMoves,
  other,
  toCells,
  findCore,
  attackMap,
  type GameState,
  type Move,
  type Side,
} from './rules.ts';

export type Level = 'easy' | 'normal' | 'hard';

const WIN = 10000;
const ENERGY_VALUE = 0.42;

interface Ctx {
  nodes: number;
  deadline: number;
  aborted: boolean;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function evaluate(cells: Int8Array, side: Side): number {
  let s = 0;
  for (let i = 0; i < CELLS; i++) {
    const c = cells[i];
    if (!c) continue;
    const mine = c > 0 === (side === 0);
    const k = c > 0 ? c : -c;
    if (k === CORE) continue;
    const x = i % SIZE;
    const y = (i / SIZE) | 0;
    let v = VALUE[k];
    if (k === SPARK) v += (c > 0 ? SIZE - 2 - y : y - 1) * 0.14;
    // Light centralisation.
    v += (3 - Math.max(Math.abs(x - 3), Math.abs(y - 3))) * 0.05;
    s += mine ? v : -v;
  }
  // Mobility and Core safety.
  const myMoves = genMoves(cells, side).length;
  const opp = other(side);
  const oppMoves = genMoves(cells, opp).length;
  s += (myMoves - oppMoves) * 0.035;
  const myCore = findCore(cells, side);
  const oppCore = findCore(cells, opp);
  if (myCore >= 0 && attackMap(cells, opp)[myCore]) s -= 0.9;
  if (oppCore >= 0 && attackMap(cells, side)[oppCore]) s += 0.9;
  return s;
}

function make(cells: Int8Array, m: number): number {
  const from = m >> 6;
  const to = m & 63;
  const cap = cells[to];
  let p = cells[from];
  if (p === SPARK && to < SIZE) p = NOVA;
  else if (p === -SPARK && to >= CELLS - SIZE) p = -NOVA;
  cells[to] = p;
  cells[from] = 0;
  return cap;
}

function unmake(cells: Int8Array, m: number, cap: number, piece: number): void {
  cells[m >> 6] = piece;
  cells[m & 63] = cap;
}

/** Captures first (most valuable victim), then quiet moves. */
function orderMoves(cells: Int8Array, moves: number[]): number[] {
  const scored = moves.map((m) => {
    const v = cells[m & 63];
    const a = cells[m >> 6];
    const victim = v ? VALUE[v > 0 ? v : -v] + (Math.abs(v) === CORE ? 100 : 0) : 0;
    return { m, s: victim ? 10 + victim * 10 - VALUE[a > 0 ? a : -a] : 0 };
  });
  scored.sort((p, q) => q.s - p.s);
  return scored.map((x) => x.m);
}

function quiesce(cells: Int8Array, side: Side, alpha: number, beta: number, ply: number, ctx: Ctx, qd: number): number {
  ctx.nodes++;
  const stand = evaluate(cells, side);
  if (stand >= beta) return stand;
  if (stand > alpha) alpha = stand;
  if (qd <= 0) return stand;
  const moves = genMoves(cells, side).filter((m) => cells[m & 63] !== 0);
  for (const m of orderMoves(cells, moves)) {
    const cap = cells[m & 63];
    if ((cap > 0 ? cap : -cap) === CORE) return WIN - ply;
    const piece = cells[m >> 6];
    make(cells, m);
    const v = -quiesce(cells, other(side), -beta, -alpha, ply + 1, ctx, qd - 1);
    unmake(cells, m, cap, piece);
    if (v >= beta) return v;
    if (v > alpha) alpha = v;
  }
  return alpha;
}

function negamax(cells: Int8Array, side: Side, depth: number, alpha: number, beta: number, ply: number, ctx: Ctx): number {
  if ((++ctx.nodes & 1023) === 0 && now() > ctx.deadline) ctx.aborted = true;
  if (ctx.aborted) return 0;
  if (depth <= 0) return quiesce(cells, side, alpha, beta, ply, ctx, 4);
  const moves = genMoves(cells, side);
  if (!moves.length) return evaluate(cells, side);
  let best = -Infinity;
  for (const m of orderMoves(cells, moves)) {
    const cap = cells[m & 63];
    if ((cap > 0 ? cap : -cap) === CORE) return WIN - ply;
    const piece = cells[m >> 6];
    make(cells, m);
    const v = -negamax(cells, other(side), depth - 1, -beta, -alpha, ply + 1, ctx);
    unmake(cells, m, cap, piece);
    if (v > best) best = v;
    if (v > alpha) alpha = v;
    if (alpha >= beta) break;
  }
  return best;
}

/** Value (for `side`) of the position with `side` to move, searched to `depth`. */
function searchValue(cells: Int8Array, side: Side, depth: number, budgetMs: number): number {
  const ctx: Ctx = { nodes: 0, deadline: now() + budgetMs, aborted: false };
  let val = evaluate(cells, side);
  for (let d = 1; d <= depth; d++) {
    const v = negamax(cells, side, d, -Infinity, Infinity, 0, ctx);
    if (ctx.aborted) break;
    val = v;
  }
  return val;
}

const SETTINGS: Record<Level, { depth: number; noise: number; budget: number; blunder: number }> = {
  easy: { depth: 1, noise: 1.6, budget: 40, blunder: 0.18 },
  normal: { depth: 2, noise: 0.45, budget: 120, blunder: 0.03 },
  hard: { depth: 3, noise: 0.08, budget: 450, blunder: 0 },
};

export function chooseMove(state: GameState, side: Side, level: Level, rnd: () => number = Math.random): Move | null {
  const cfg = SETTINGS[level];
  const cells = toCells(state.board);
  const moves = genMoves(cells, side);
  if (!moves.length) return null;
  const pack = (m: number): Move => ({ from: m >> 6, to: m & 63 });

  // A Core capture always wins on the spot.
  for (const m of moves) if (Math.abs(cells[m & 63]) === CORE) return pack(m);
  if (rnd() < cfg.blunder) return pack(moves[Math.floor(rnd() * moves.length)]);

  // Iterative deepening at the root, keeping the deepest fully searched scores.
  const ordered = orderMoves(cells, moves);
  let scores = ordered.map(() => 0);
  const ctx: Ctx = { nodes: 0, deadline: now() + cfg.budget, aborted: false };
  for (let d = 1; d <= cfg.depth; d++) {
    const next: number[] = [];
    for (const m of ordered) {
      const cap = cells[m & 63];
      const piece = cells[m >> 6];
      make(cells, m);
      const v = -negamax(cells, other(side), d - 1, -Infinity, Infinity, 1, ctx);
      unmake(cells, m, cap, piece);
      if (ctx.aborted) break;
      next.push(v);
    }
    if (ctx.aborted) break;
    scores = next;
  }
  let best = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < ordered.length; i++) {
    const s = scores[i] + (rnd() - 0.5) * cfg.noise;
    if (s > bestScore) {
      bestScore = s;
      best = i;
    }
  }
  return pack(ordered[best]);
}

/** How much is moving first worth this round (material units)? */
export function tempoValue(state: GameState, side: Side, depth = 2, budgetMs = 160): { first: number; second: number } {
  const cells = toCells(state.board);
  const first = searchValue(cells, side, depth, budgetMs / 2);
  const second = -searchValue(cells, other(side), depth, budgetMs / 2);
  return { first, second };
}

export function chooseBid(state: GameState, side: Side, level: Level, rnd: () => number = Math.random): number {
  const my = state.energy[side];
  if (my <= 0) return 0;
  const opp = other(side);
  const theirs = state.energy[opp];
  const holdEdge = state.edge === side;
  const depth = level === 'easy' ? 1 : 2;
  const { first, second } = tempoValue(state, side, depth, level === 'hard' ? 260 : 120);
  const decisive = first > WIN / 2 || second < -WIN / 2;
  const randInt = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));

  if (decisive) {
    if (level === 'easy') return rnd() < 0.7 ? my : randInt(0, my);
    // Beat their maximum as cheaply as possible.
    const need = holdEdge ? theirs : theirs + 1;
    return need <= my ? need : my;
  }

  const tempo = first - second;
  const worth = Math.max(0, Math.floor(tempo / (2 * ENERGY_VALUE)));

  if (level === 'easy') {
    return Math.min(my, Math.max(0, rnd() < 0.5 ? randInt(0, 2) : worth + randInt(-1, 1)));
  }
  if (level === 'normal') {
    if (worth === 0) return rnd() < 0.2 ? Math.min(1, my) : 0;
    return Math.max(0, Math.min(my, worth + randInt(-1, 1)));
  }
  // Hard: tempo looks the same from both sides, so guess their bid from it.
  if (worth === 0) return rnd() < 0.12 && my >= 3 ? 1 : 0;
  const guess = Math.min(theirs, worth);
  const target = holdEdge ? guess : guess + 1;
  const cap = Math.min(my, worth + 1);
  if (target <= cap) return Math.min(my, target + (rnd() < 0.25 ? 1 : 0));
  // Can't win cheaply: let them pay us, but sometimes contest anyway.
  return rnd() < 0.25 ? Math.min(my, worth) : 0;
}
