import type { GameEvent, GameState, Side } from './rules.ts';

/** Seconds allowed per decision in online games. */
export const BID_SECONDS = 25;
export const MOVE_SECONDS = 45;

export type ClientMsg =
  | { t: 'quick'; name: string }
  | { t: 'create'; name: string }
  | { t: 'join'; code: string; name: string }
  | { t: 'resume'; code: string; token: string }
  | { t: 'bid'; amount: number }
  | { t: 'move'; from: number; to: number }
  | { t: 'resign' }
  | { t: 'rematch' }
  | { t: 'leave' };

export type ServerMsg =
  | { t: 'queued' }
  | { t: 'room'; code: string }
  | {
      t: 'start';
      code: string;
      side: Side;
      token: string;
      names: [string, string];
      state: GameState;
      /** ms left on the current decision clock, null when no clock runs. */
      deadlineIn: number | null;
      locked: [boolean, boolean];
      myBid: number | null;
      resumed: boolean;
    }
  | { t: 'locked'; side: Side }
  | { t: 'update'; state: GameState; events: GameEvent[]; deadlineIn: number | null }
  | { t: 'opp'; status: 'left' | 'back' | 'rematch' | 'gone' }
  | { t: 'error'; code: string; msg: string };
