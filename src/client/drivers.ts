/**
 * A Driver owns the authoritative game for the view:
 *  - LocalDriver: vs bot, or pass-and-play on one device.
 *  - OnlineDriver: the server is authoritative; moves are applied
 *    optimistically with the shared rules and reconciled with the server.
 */
import {
  newGame,
  resolveBids,
  applyMove,
  endGame,
  other,
  type GameEvent,
  type GameState,
  type Result,
  type Side,
} from '../shared/rules.ts';
import type { Level } from '../shared/ai.ts';
import type { ServerMsg } from '../shared/protocol.ts';
import { botBid, botMove } from './bot.ts';
import type { Net } from './net.ts';

export type Mode = 'bot' | 'local' | 'online';

export interface DriverListener {
  update(state: GameState, events: GameEvent[], deadlineIn: number | null): void;
  locked(side: Side): void;
  notice(msg: string, tone?: 'info' | 'warn' | 'good'): void;
  started(): void;
  rematchOffer(): void;
}

export interface Driver {
  readonly mode: Mode;
  /** Sides controlled on this device. */
  readonly human: Side[];
  /** Side shown at the bottom of the board. */
  readonly perspective: Side;
  readonly names: [string, string];
  readonly state: GameState;
  /** Bid lock status + this device's own pending bid (after resume). */
  readonly locked: [boolean, boolean];
  readonly ownBid: number | null;
  readonly deadlineIn: number | null;
  listener: DriverListener | null;
  bid(side: Side, amount: number): void;
  move(side: Side, from: number, to: number): void;
  resign(side: Side): void;
  rematch(): void;
  /** Called by the view whenever it has finished animating. */
  idle(): void;
  dispose(): void;
}

const LEVEL_NAME: Record<Level, string> = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const randomSide = (): Side => (Math.random() < 0.5 ? 0 : 1);

export class LocalDriver implements Driver {
  readonly mode: Mode;
  readonly human: Side[];
  readonly perspective: Side = 0;
  readonly names: [string, string];
  state: GameState;
  locked: [boolean, boolean] = [false, false];
  ownBid: number | null = null;
  deadlineIn = null;
  listener: DriverListener | null = null;
  private bids: [number | null, number | null] = [null, null];
  private readonly bot: Side | null;
  private readonly level: Level;
  private busy = false;
  private disposed = false;

  constructor(mode: 'bot' | 'local', level: Level, playerName: string) {
    this.mode = mode;
    this.level = level;
    this.bot = mode === 'bot' ? 1 : null;
    this.human = mode === 'bot' ? [0] : [0, 1];
    this.names = mode === 'bot' ? [playerName || 'You', `Bot · ${LEVEL_NAME[level]}`] : ['Aurora', 'Ember'];
    this.state = newGame(randomSide());
  }

  private emit(r: Result): void {
    this.state = r.state;
    if (r.state.phase === 'bid' || r.state.phase === 'over') {
      this.bids = [null, null];
      this.locked = [false, false];
    }
    this.listener?.update(r.state, r.events, null);
  }

  bid(side: Side, amount: number): void {
    if (this.state.phase !== 'bid' || this.bids[side] !== null) return;
    this.bids[side] = amount;
    this.locked[side] = true;
    this.listener?.locked(side);
    const [a, b] = this.bids;
    if (a !== null && b !== null) this.emit(resolveBids(this.state, [a, b]));
  }

  move(side: Side, from: number, to: number): void {
    try {
      this.emit(applyMove(this.state, side, from, to));
    } catch (e) {
      this.listener?.notice((e as Error).message, 'warn');
    }
  }

  resign(side: Side): void {
    this.emit(endGame(this.state, other(side), 'resign'));
  }

  rematch(): void {
    this.state = newGame(randomSide());
    this.bids = [null, null];
    this.locked = [false, false];
    this.busy = false;
    this.listener?.started();
  }

  idle(): void {
    if (this.disposed || this.bot === null || this.busy) return;
    const s = this.state;
    const bot = this.bot;
    if (s.phase === 'bid' && this.bids[bot] === null) {
      this.busy = true;
      void (async () => {
        const [b] = await Promise.all([botBid(s, bot, this.level), wait(450 + Math.random() * 700)]);
        this.busy = false;
        if (this.disposed || this.state !== s) return;
        this.bid(bot, b);
      })();
    } else if (s.phase === 'move' && s.order[s.step] === bot) {
      this.busy = true;
      void (async () => {
        const [m] = await Promise.all([botMove(s, bot, this.level), wait(380 + Math.random() * 520)]);
        this.busy = false;
        if (this.disposed || this.state !== s) return;
        if (m) this.move(bot, m.from, m.to);
      })();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.listener = null;
  }
}

type StartMsg = Extract<ServerMsg, { t: 'start' }>;

export class OnlineDriver implements Driver {
  readonly mode: Mode = 'online';
  human: Side[];
  perspective: Side;
  names: [string, string];
  state: GameState;
  locked: [boolean, boolean];
  ownBid: number | null;
  deadlineIn: number | null;
  listener: DriverListener | null = null;
  private readonly net: Net;
  private readonly off: () => void;
  private expect: string | null = null;

  constructor(net: Net, start: StartMsg) {
    this.net = net;
    this.human = [start.side];
    this.perspective = start.side;
    this.names = start.names;
    this.state = start.state;
    this.locked = start.locked;
    this.ownBid = start.myBid;
    this.deadlineIn = start.deadlineIn;
    net.resume = { code: start.code, token: start.token };
    this.off = net.on((m) => this.onMsg(m));
    net.onStatus = (s) => {
      if (s === 'reconnecting') this.listener?.notice('Connection lost, reconnecting…', 'warn');
    };
  }

  private applyStart(m: StartMsg): void {
    this.human = [m.side];
    this.perspective = m.side;
    this.names = m.names;
    this.state = m.state;
    this.locked = m.locked;
    this.ownBid = m.myBid;
    this.deadlineIn = m.deadlineIn;
    this.expect = null;
    this.net.resume = { code: m.code, token: m.token };
    this.listener?.started();
    if (m.resumed) this.listener?.notice('Reconnected', 'good');
  }

  private onMsg(m: ServerMsg): void {
    switch (m.t) {
      case 'start':
        this.applyStart(m);
        break;
      case 'locked':
        this.locked[m.side] = true;
        this.listener?.locked(m.side);
        break;
      case 'update': {
        const sig = JSON.stringify(m.events);
        const echoed = this.expect !== null && this.expect === sig;
        this.expect = null;
        this.state = m.state;
        if (m.state.phase !== 'move') {
          this.locked = [false, false];
          this.ownBid = null;
        }
        // Our optimistic move already animated these events: just resync silently.
        this.listener?.update(m.state, echoed ? [] : m.events, m.deadlineIn);
        break;
      }
      case 'opp':
        if (m.status === 'left') this.listener?.notice('Opponent disconnected. Waiting for them…', 'warn');
        else if (m.status === 'back') this.listener?.notice('Opponent is back', 'good');
        else if (m.status === 'gone') this.listener?.notice('Opponent left the game', 'warn');
        else if (m.status === 'rematch') this.listener?.rematchOffer();
        break;
      case 'error':
        this.listener?.notice(m.msg, 'warn');
        if (m.code === 'no-resume') this.net.resume = null;
        break;
    }
  }

  bid(side: Side, amount: number): void {
    if (this.state.phase !== 'bid' || this.locked[side]) return;
    this.locked[side] = true;
    this.ownBid = amount;
    this.net.send({ t: 'bid', amount });
    this.listener?.locked(side);
  }

  move(side: Side, from: number, to: number): void {
    let r: Result;
    try {
      r = applyMove(this.state, side, from, to);
    } catch (e) {
      this.listener?.notice((e as Error).message, 'warn');
      return;
    }
    this.expect = JSON.stringify(r.events);
    this.state = r.state;
    this.net.send({ t: 'move', from, to });
    this.listener?.update(r.state, r.events, null);
  }

  resign(): void {
    this.net.send({ t: 'resign' });
  }

  rematch(): void {
    this.net.send({ t: 'rematch' });
  }

  idle(): void {
    /* server drives the game */
  }

  dispose(): void {
    this.off();
    this.net.send({ t: 'leave' });
    this.net.resume = null;
    this.net.close();
    this.listener = null;
  }
}
