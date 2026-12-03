import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseMove, chooseBid } from '../src/shared/ai.ts';
import {
  newGame,
  resolveBids,
  applyMove,
  legalMoves,
  idx,
  CELLS,
  CORE,
  LANCER,
  SPARK,
  type GameState,
  type Side,
} from '../src/shared/rules.ts';

function seeded(seed: number): () => number {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function corePosition(): GameState {
  const s = newGame(0);
  s.board = new Array(CELLS).fill(null);
  s.board[idx(3, 3)] = { id: 1, kind: LANCER, side: 0 };
  s.board[idx(3, 1)] = { id: 2, kind: CORE, side: 1 };
  s.board[idx(0, 6)] = { id: 3, kind: CORE, side: 0 };
  s.board[idx(6, 1)] = { id: 4, kind: SPARK, side: 1 };
  return s;
}

test('bot captures the core when it can', () => {
  const s = corePosition();
  s.phase = 'move';
  s.order = [0, 1];
  for (const level of ['easy', 'normal', 'hard'] as const) {
    const m = chooseMove(s, 0, level, seeded(7));
    assert.deepEqual(m, { from: idx(3, 3), to: idx(3, 1) });
  }
});

test('bot goes all-in-ish when moving first decides the game', () => {
  const s = corePosition();
  // Ember holds edge; Aurora can win the bid by bidding Ember's energy + 1.
  s.edge = 1;
  s.energy = [6, 4];
  const b = chooseBid(s, 0, 'hard', seeded(3));
  assert.equal(b, 5);
  // Ember's core is attacked: Ember must bid to move first, bids everything it has.
  const e = chooseBid(s, 1, 'hard', seeded(3));
  assert.equal(e, 4);
});

test('bids are always within energy', () => {
  const s = newGame(0);
  for (let i = 0; i < 20; i++) {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const b = chooseBid(s, (i % 2) as Side, level, seeded(i));
      assert.ok(b >= 0 && b <= 5 && Number.isInteger(b));
    }
  }
});

test('bot vs bot plays a complete legal game', () => {
  let s = newGame(0);
  const rnd = seeded(42);
  let guard = 0;
  while (s.phase !== 'over' && guard++ < 400) {
    if (s.phase === 'bid') {
      s = resolveBids(s, [chooseBid(s, 0, 'normal', rnd), chooseBid(s, 1, 'normal', rnd)]).state;
    } else {
      const side = s.order[s.step];
      const m = chooseMove(s, side, 'normal', rnd);
      assert.ok(m, 'mover has a move');
      assert.ok(legalMoves(s, side).some((x) => x.from === m.from && x.to === m.to));
      s = applyMove(s, side, m.from, m.to).state;
    }
    assert.equal(s.energy[0] + s.energy[1], 10, 'energy is conserved');
  }
  assert.equal(s.phase, 'over');
});
