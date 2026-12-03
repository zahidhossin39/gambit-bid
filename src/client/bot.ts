/**
 * Runs the bot in a Web Worker so search never blocks animations.
 * Falls back to the main thread if workers are unavailable.
 */
import type { Level } from '../shared/ai.ts';
import type { GameState, Move, Side } from '../shared/rules.ts';

let worker: Worker | null = null;
let failed = false;
let seq = 0;
const pending = new Map<number, (r: unknown) => void>();

function getWorker(): Worker | null {
  if (worker || failed) return worker;
  try {
    worker = new Worker(new URL('./ai.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; result: unknown }>) => {
      const fn = pending.get(e.data.id);
      pending.delete(e.data.id);
      fn?.(e.data.result);
    };
    worker.onerror = () => {
      failed = true;
      worker?.terminate();
      worker = null;
    };
  } catch {
    failed = true;
    worker = null;
  }
  return worker;
}

async function local(type: 'bid' | 'move', state: GameState, side: Side, level: Level): Promise<unknown> {
  const ai = await import('../shared/ai.ts');
  return type === 'bid' ? ai.chooseBid(state, side, level) : ai.chooseMove(state, side, level);
}

function ask(type: 'bid' | 'move', state: GameState, side: Side, level: Level): Promise<unknown> {
  const w = getWorker();
  if (!w) return local(type, state, side, level);
  return new Promise((resolve) => {
    const id = ++seq;
    let done = false;
    const finish = (r: unknown) => {
      if (done) return;
      done = true;
      resolve(r);
    };
    pending.set(id, finish);
    // Safety net: if the worker dies mid-request, compute locally.
    setTimeout(() => {
      if (!done) {
        pending.delete(id);
        void local(type, state, side, level).then(finish);
      }
    }, 4000);
    w.postMessage({ id, type, state, side, level });
  });
}

export const botBid = (s: GameState, side: Side, level: Level) => ask('bid', s, side, level) as Promise<number>;
export const botMove = (s: GameState, side: Side, level: Level) => ask('move', s, side, level) as Promise<Move | null>;
