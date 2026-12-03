import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame,
  resolveBids,
  applyMove,
  legalMoves,
  targets,
  toCells,
  idx,
  endGame,
  CORE,
  LANCER,
  LEAPER,
  SPARK,
  NOVA,
  CELLS,
  MAX_ROUNDS,
  type GameState,
  type Piece,
} from '../src/shared/rules.ts';

function empty(): GameState {
  const s = newGame(0);
  s.board = new Array(CELLS).fill(null);
  return s;
}
let nextId = 1000;
function put(s: GameState, x: number, y: number, kind: Piece['kind'], side: 0 | 1): void {
  s.board[idx(x, y)] = { id: nextId++, kind, side };
}

test('start position is symmetric with 12 pieces a side and 10 total energy', () => {
  const s = newGame(1);
  const count = [0, 0];
  for (const p of s.board) if (p) count[p.side]++;
  assert.deepEqual(count, [12, 12]);
  assert.equal(s.energy[0] + s.energy[1], 10);
  assert.equal(s.phase, 'bid');
  assert.equal(s.edge, 1);
});

test('higher bid moves first and pays the bid to the loser', () => {
  const { state, events } = resolveBids(newGame(0), [3, 1]);
  assert.deepEqual(state.order, [0, 1]);
  assert.deepEqual(state.energy, [2, 8]);
  assert.equal(state.phase, 'move');
  assert.equal(events[0].type, 'reveal');
});

test('tie goes to the edge holder, who pays and passes the edge', () => {
  const { state, events } = resolveBids(newGame(1), [2, 2]);
  assert.deepEqual(state.order, [1, 0]);
  assert.equal(state.edge, 0);
  assert.deepEqual(state.energy, [7, 3]);
  const ev = events[0];
  assert.ok(ev.type === 'reveal' && ev.tie);
});

test('bids are clamped to available energy and floored', () => {
  const { state } = resolveBids(newGame(0), [99, 2.9]);
  assert.deepEqual(state.bids, [5, 2]);
});

test('both players move once per round, then a new bid starts', () => {
  let s = resolveBids(newGame(0), [1, 0]).state;
  const m0 = legalMoves(s, 0)[0];
  s = applyMove(s, 0, m0.from, m0.to).state;
  assert.equal(s.phase, 'move');
  assert.throws(() => applyMove(s, 0, m0.to, m0.from), /Not your turn/);
  const m1 = legalMoves(s, 1)[0];
  const r = applyMove(s, 1, m1.from, m1.to);
  assert.equal(r.state.phase, 'bid');
  assert.equal(r.state.round, 2);
  assert.ok(r.events.some((e) => e.type === 'round'));
});

test('winning the bid right after moving last is flagged as a double move', () => {
  let s = resolveBids(newGame(0), [1, 0]).state; // Aurora first
  let m = legalMoves(s, 0)[0];
  s = applyMove(s, 0, m.from, m.to).state;
  m = legalMoves(s, 1)[0];
  s = applyMove(s, 1, m.from, m.to).state; // Ember moved last
  const r = resolveBids(s, [0, 2]);
  const ev = r.events[0];
  assert.ok(ev.type === 'reveal' && ev.double && ev.winner === 1);
});

test('illegal moves are rejected', () => {
  const s = resolveBids(newGame(0), [1, 0]).state;
  assert.throws(() => applyMove(s, 0, idx(3, 6), idx(3, 3)), /Illegal/);
  assert.throws(() => applyMove(s, 0, idx(3, 0), idx(3, 1)), /No piece/);
  assert.throws(() => applyMove(s, 0, -1, 5), /Bad square/);
});

test('lancer slides up to 3 orthogonally and stops at blockers', () => {
  const s = empty();
  put(s, 3, 3, LANCER, 0);
  put(s, 3, 1, SPARK, 1);
  put(s, 5, 3, SPARK, 0);
  const t = targets(toCells(s.board), idx(3, 3)).sort((a, b) => a - b);
  const expect = [idx(3, 2), idx(3, 1), idx(3, 4), idx(3, 5), idx(3, 6), idx(2, 3), idx(1, 3), idx(0, 3), idx(4, 3)].sort(
    (a, b) => a - b,
  );
  assert.deepEqual(t, expect);
});

test('leaper jumps to every square exactly two away, over pieces', () => {
  const s = empty();
  put(s, 3, 3, LEAPER, 0);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) put(s, 3 + dx, 3 + dy, SPARK, 1);
  assert.equal(targets(toCells(s.board), idx(3, 3)).length, 16);
});

test('spark promotes to nova on the last row', () => {
  const s = empty();
  put(s, 2, 1, SPARK, 0);
  put(s, 0, 6, CORE, 0);
  put(s, 6, 0, CORE, 1);
  s.phase = 'move';
  s.order = [0, 1];
  const r = applyMove(s, 0, idx(2, 1), idx(2, 0));
  assert.equal(r.state.board[idx(2, 0)]?.kind, NOVA);
  const ev = r.events[0];
  assert.ok(ev.type === 'move' && ev.promoted);
});

test('capturing the core wins immediately', () => {
  const s = empty();
  put(s, 3, 3, LANCER, 0);
  put(s, 3, 1, CORE, 1);
  put(s, 0, 6, CORE, 0);
  s.phase = 'move';
  s.order = [0, 1];
  const r = applyMove(s, 0, idx(3, 3), idx(3, 1));
  assert.equal(r.state.phase, 'over');
  assert.equal(r.state.winner, 0);
  assert.equal(r.state.reason, 'core');
});

test('a side with no legal moves passes automatically', () => {
  const none = empty();
  put(none, 3, 3, CORE, 0);
  put(none, 0, 6, SPARK, 1); // Ember spark on its promotion row has no forward squares.
  const r = resolveBids(none, [0, 1]); // Ember wins the bid but cannot move
  assert.ok(r.events.some((e) => e.type === 'pass' && e.side === 1));
  assert.equal(r.state.phase, 'move');
  assert.equal(r.state.order[r.state.step], 0);
});

test('round limit ends the game on material', () => {
  let s = newGame(0);
  s.round = MAX_ROUNDS;
  s = resolveBids(s, [1, 0]).state;
  let m = legalMoves(s, 0)[0];
  s = applyMove(s, 0, m.from, m.to).state;
  m = legalMoves(s, 1)[0];
  const r = applyMove(s, 1, m.from, m.to);
  assert.equal(r.state.phase, 'over');
  assert.equal(r.state.reason, 'rounds');
});

test('resign ends the game once', () => {
  const r = endGame(newGame(0), 1, 'resign');
  assert.equal(r.state.winner, 1);
  assert.equal(endGame(r.state, 0, 'resign').events.length, 0);
});

test('state survives a JSON round trip (network safe)', () => {
  const s = resolveBids(newGame(0), [2, 1]).state;
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});
