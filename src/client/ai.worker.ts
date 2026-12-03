/// <reference lib="webworker" />
import { chooseBid, chooseMove, type Level } from '../shared/ai.ts';
import type { GameState, Side } from '../shared/rules.ts';

interface Req {
  id: number;
  type: 'bid' | 'move';
  state: GameState;
  side: Side;
  level: Level;
}

const scope = self as unknown as { onmessage: ((e: MessageEvent<Req>) => void) | null; postMessage(m: unknown): void };

scope.onmessage = (e) => {
  const { id, type, state, side, level } = e.data;
  const result = type === 'bid' ? chooseBid(state, side, level) : chooseMove(state, side, level);
  scope.postMessage({ id, result });
};
