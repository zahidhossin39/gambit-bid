import {
  CORE,
  LEAPER,
  KIND_NAME,
  attackMap,
  findCore,
  mover,
  other,
  targets,
  toCells,
  NOVA,
  VALUE,
  type GameEvent,
  type GameState,
  type Kind,
  type Side,
} from '../shared/rules.ts';
import { BID_SECONDS, MOVE_SECONDS } from '../shared/protocol.ts';
import { BoardRenderer } from './renderer.ts';
import { PALETTE, iconURL } from './sprites.ts';
import { h, sleep } from './dom.ts';
import { sfx, buzz } from './audio.ts';
import { settings, save } from './store.ts';
import { openModal, confirmDialog, toast, showRules, type ModalHandle } from './ui.ts';
import type { Driver } from './drivers.ts';

const color = (s: Side) => PALETTE[s].main;

interface Hud {
  el: HTMLElement;
  name: HTMLElement;
  status: HTMLElement;
  orbs: HTMLElement[];
  num: HTMLElement;
  edge: HTMLElement;
  caps: HTMLElement;
  timer: HTMLElement;
  timerText: HTMLElement;
}

interface Batch {
  state: GameState;
  events: GameEvent[];
  deadlineIn: number | null;
}

export class GameView {
  readonly root: HTMLElement;
  private readonly d: Driver;
  private readonly r: BoardRenderer;
  private readonly canvas: HTMLCanvasElement;
  private readonly fx: HTMLElement;
  private readonly toasts: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly roundEl: HTMLElement;
  private readonly hudSlots: { top: HTMLElement; bottom: HTMLElement };
  private huds!: [Hud, Hud];
  private state: GameState;
  private bottom: Side = 0;
  private queue: Batch[] = [];
  private busy = false;
  private disposed = false;
  private sel: number | null = null;
  private selTargets: number[] = [];
  private dragFrom: number | null = null;
  private dragStart = { x: 0, y: 0 };
  private dragging = false;
  private bidVal = 0;
  /** Kinds each side has captured, as shown in the HUD (ahead of state during animations). */
  private caps: [Kind[], Kind[]] = [[], []];
  /** Whose draft `bidVal` is: pass & play must never show one player's bid to the other. */
  private bidFor: Side | null = null;
  private myBids: [number | null, number | null] = [null, null];
  private revealedFor: Side | null = null;
  private deadlineAt: number | null = null;
  private deadlineTotal = 1;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private lastTick = -1;
  private overModal: ModalHandle | null = null;
  private overNote: HTMLElement | null = null;
  onExit: () => void = () => {};

  constructor(driver: Driver) {
    this.d = driver;
    this.state = driver.state;
    this.canvas = h('canvas', { class: 'board', 'aria-label': 'Game board' });
    this.fx = h('div', { class: 'fx-layer' });
    this.toasts = h('div', { class: 'toast-layer' });
    this.panel = h('section', { class: 'panel' });
    this.roundEl = h('div', { class: 'round' });
    this.hudSlots = { top: h('div', { class: 'hud-slot top' }), bottom: h('div', { class: 'hud-slot bottom' }) };
    let wrap: HTMLElement;
    this.root = h(
      'div',
      { class: 'screen game' },
      h(
        'header',
        { class: 'topbar' },
        h('button', { class: 'icon-btn', 'aria-label': 'Menu', onclick: () => this.openMenu() }, menuIcon()),
        this.roundEl,
        h('button', { class: 'icon-btn', 'aria-label': 'How to play', onclick: () => showRules() }, '?'),
      ),
      this.hudSlots.top,
      (wrap = h('div', { class: 'board-wrap' }, h('div', { class: 'board-box' }, this.canvas, this.fx, this.toasts))),
      this.hudSlots.bottom,
      this.panel,
    );
    this.r = new BoardRenderer(this.canvas, wrap);
    this.bindInput();
    driver.listener = {
      update: (state, events, deadlineIn) => this.enqueue({ state, events, deadlineIn }),
      locked: (side) => this.onLocked(side),
      notice: (msg, tone) => toast(this.toasts, msg, tone ?? 'info'),
      started: () => this.reset(),
      rematchOffer: () => this.onRematchOffer(),
    };
  }

  /** Call after `root` is in the DOM. */
  mount(): void {
    this.r.resize();
    this.r.start();
    this.reset();
    this.timerId = setInterval(() => this.tickTimer(), 200);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timerId) clearInterval(this.timerId);
    this.overModal?.close();
    this.r.dispose();
    this.d.dispose();
  }

  /* ------------------------------ helpers ------------------------------- */

  private isHuman(s: Side): boolean {
    return this.d.human.includes(s);
  }

  private label(s: Side): string {
    if (this.d.mode === 'local') return this.d.names[s];
    if (this.isHuman(s)) return 'You';
    return this.d.names[s];
  }

  /** Label for the middle of a sentence ("to you", not "to You"). */
  private obj(s: Side): string {
    const l = this.label(s);
    return l === 'You' ? 'you' : l;
  }

  /** Subject + agreeing verb: "You move" / "Ember moves". */
  private says(s: Side, singular: string, plural: string, mid = false): string {
    const l = mid ? this.obj(s) : this.label(s);
    return `${l} ${l.toLowerCase() === 'you' ? plural : singular}`;
  }

  private hud(s: Side): Hud {
    return this.huds[s];
  }

  /** Human side that still has to enter a bid, in order. */
  private bidder(): Side | null {
    if (this.state.phase !== 'bid') return null;
    for (const s of this.d.human) if (!this.d.locked[s]) return s;
    return null;
  }

  private canMove(): Side | null {
    if (this.busy || this.queue.length) return null;
    const m = mover(this.state);
    return m !== null && this.isHuman(m) ? m : null;
  }

  /* ------------------------------ lifecycle ----------------------------- */

  private reset(): void {
    this.queue = [];
    this.state = this.d.state;
    this.bottom = this.d.perspective;
    this.myBids = [null, null];
    if (this.d.ownBid !== null) this.myBids[this.d.perspective] = this.d.ownBid;
    this.revealedFor = null;
    this.overModal?.close();
    this.overModal = null;
    this.clearSelection();
    this.r.setFlip(this.bottom === 1);
    this.buildHuds();
    this.applyState(this.state);
    this.setDeadline(this.d.deadlineIn);
    this.d.idle();
  }

  private buildHuds(): void {
    const mk = (s: Side): Hud => {
      const name = h('div', { class: 'hud-name' });
      const status = h('div', { class: 'hud-status' });
      const edge = h('div', { class: 'hud-edge', title: 'Edge: wins tied bids' }, '◆', h('span', null, ' Edge'));
      const caps = h('div', { class: 'hud-caps' });
      const orbs = Array.from({ length: 10 }, () => h('i', { class: 'orb' }));
      const num = h('div', { class: 'hud-num' });
      const timerText = h('span');
      const timer = h('div', { class: 'hud-timer' }, timerText);
      const el = h(
        'section',
        { class: 'hud', style: `--c:${color(s)}` },
        h('img', { class: 'hud-avatar', src: iconURL(CORE, s, 72), alt: '' }),
        h('div', { class: 'hud-who' }, h('div', { class: 'hud-line' }, name, edge), h('div', { class: 'hud-line' }, status, caps)),
        h('div', { class: 'hud-energy' }, h('div', { class: 'orbs' }, ...orbs), num),
        timer,
      );
      return { el, name, status, orbs, num, edge, caps, timer, timerText };
    };
    this.huds = [mk(0), mk(1)];
    this.hudSlots.bottom.replaceChildren(this.huds[this.bottom].el);
    this.hudSlots.top.replaceChildren(this.huds[other(this.bottom)].el);
  }

  /* ------------------------------ event queue --------------------------- */

  private enqueue(b: Batch): void {
    this.queue.push(b);
    if (!this.busy) void this.pump();
  }

  private async pump(): Promise<void> {
    this.busy = true;
    while (this.queue.length && !this.disposed) {
      const b = this.queue.shift()!;
      this.clearSelection();
      this.renderPanel();
      for (const ev of b.events) {
        if (this.disposed) return;
        await this.play(ev, b.state);
      }
      this.state = b.state;
      if (b.state.phase === 'bid') {
        this.revealedFor = null;
        this.myBids = [null, null];
        this.bidVal = 0;
        this.bidFor = null;
      }
      this.applyState(b.state);
      this.setDeadline(b.deadlineIn);
    }
    this.busy = false;
    if (!this.disposed) {
      this.renderPanel();
      this.d.idle();
    }
  }

  private async play(ev: GameEvent, final: GameState): Promise<void> {
    switch (ev.type) {
      case 'reveal':
        await this.reveal(ev, final);
        break;
      case 'move': {
        const p = this.state.board[ev.from];
        const jump = p?.kind === LEAPER;
        this.r.lastMove = { from: ev.from, to: ev.to, side: ev.side };
        if (jump) sfx.jump();
        else sfx.move();
        if (ev.captured !== null) setTimeout(() => sfx.capture(), jump ? 300 : 160);
        await this.r.animateMove(ev);
        if (ev.captured !== null) {
          if (settings.haptics) buzz(ev.captured === CORE ? [30, 40, 60] : 25);
          this.addCapture(ev.side, ev.captured);
        }
        if (ev.promoted) {
          sfx.promote();
          toast(this.toasts, `${this.label(ev.side)} promoted a Spark to a Nova!`, 'good');
        }
        // Keep the local board in step for later events in this batch.
        const b = this.state.board.slice();
        const piece = b[ev.from];
        b[ev.to] = piece && ev.promoted ? { ...piece, kind: NOVA } : piece;
        b[ev.from] = null;
        this.state = { ...this.state, board: b };
        break;
      }
      case 'pass':
        toast(this.toasts, `${this.says(ev.side, 'has', 'have')} no legal moves and ${this.label(ev.side) === 'You' ? 'pass' : 'passes'}`, 'warn');
        await sleep(700);
        break;
      case 'round':
        this.roundEl.classList.remove('bump');
        void this.roundEl.offsetWidth;
        this.roundEl.classList.add('bump');
        break;
      case 'over': {
        const core = final.lastMove?.to;
        if (ev.winner !== -1 && ev.reason === 'core' && core !== undefined) this.r.celebrate(core, ev.winner);
        const iWon = ev.winner !== -1 && this.isHuman(ev.winner) && this.d.mode !== 'local';
        const iLost = ev.winner !== -1 && !this.isHuman(ev.winner) && this.d.mode !== 'local';
        if (iLost) sfx.defeat();
        else if (iWon || this.d.mode === 'local') sfx.victory();
        await sleep(ev.reason === 'core' ? 900 : 200);
        break;
      }
    }
  }

  /* ------------------------------ state → UI ---------------------------- */

  private applyState(s: GameState): void {
    this.r.sync(s.board);
    this.r.lastMove = s.lastMove && s.lastMover !== null ? { ...s.lastMove, side: s.lastMover } : null;
    this.roundEl.replaceChildren(h('span', null, 'Round'), h('b', null, String(s.round)));
    for (const side of [0, 1] as Side[]) this.paintHud(side, s);
    this.updateThreats(s);
    this.renderPanel();
    if (s.phase === 'over' && !this.overModal) this.showOver(s);
  }

  private paintHud(side: Side, s: GameState): void {
    const H = this.hud(side);
    H.name.textContent = this.d.mode === 'online' && this.isHuman(side) ? `${this.d.names[side]} (you)` : this.d.names[side];
    this.setEnergy(side, s.energy[side]);
    H.edge.classList.toggle('on', s.edge === side);
    this.caps[side] = s.captured[side].slice();
    this.renderCaps();
    let status = '';
    let active = false;
    if (s.phase === 'bid') {
      const locked = this.d.locked[side];
      active = !locked;
      status = locked ? 'Bid locked ✓' : 'Choosing a bid…';
    } else if (s.phase === 'move') {
      const m = s.order[s.step];
      active = m === side;
      if (m === side) status = this.isHuman(side) && this.d.mode !== 'local' ? 'Your move' : this.isHuman(side) ? 'To move' : 'Thinking…';
      else status = s.order[0] === side ? 'Moved first' : 'Moves second';
    } else {
      status = s.winner === side ? 'Winner' : s.winner === -1 ? 'Draw' : '';
    }
    H.status.textContent = status;
    H.el.classList.toggle('active', active);
  }

  private setEnergy(side: Side, n: number, stake = 0): void {
    const H = this.hud(side);
    H.orbs.forEach((o, i) => {
      o.classList.toggle('on', i < n);
      o.classList.toggle('stake', i < n && i >= n - stake);
    });
    H.num.textContent = `${n}⚡`;
  }

  private addCapture(by: Side, kind: Kind): void {
    this.caps[by].push(kind);
    this.renderCaps(by, kind);
  }

  /** Captured pieces grouped by kind (most valuable first) with a ×count, plus the material lead. */
  private renderCaps(popSide?: Side, popKind?: Kind): void {
    const worth = (side: Side) => this.caps[side].reduce((n, k) => n + VALUE[k], 0);
    for (const side of [0, 1] as Side[]) {
      const counts = new Map<Kind, number>();
      for (const k of this.caps[side]) counts.set(k, (counts.get(k) ?? 0) + 1);
      const kinds = [...counts.keys()].sort((a, b) => VALUE[b] - VALUE[a] || b - a);
      const lead = worth(side) - worth(other(side));
      this.hud(side).caps.replaceChildren(
        ...kinds.map((k) => {
          const n = counts.get(k)!;
          return h(
            'span',
            { class: `cap ${side === popSide && k === popKind ? 'pop' : ''}`, title: `${n} × ${KIND_NAME[k]}` },
            h('img', { src: iconURL(k, other(side), 36), alt: KIND_NAME[k] }),
            n > 1 ? h('b', null, `×${n}`) : null,
          );
        }),
        ...(lead > 0 ? [h('em', { class: 'cap-lead' }, `+${lead}`)] : []),
      );
    }
  }

  private focusSide(s: GameState): Side {
    if (s.phase === 'move') {
      const m = s.order[s.step];
      if (this.isHuman(m)) return m;
    }
    if (s.phase === 'bid' && this.d.mode === 'local') return this.bidder() ?? this.bottom;
    return this.bottom;
  }

  private updateThreats(s: GameState): void {
    const cells = toCells(s.board);
    const focus = this.focusSide(s);
    const att = attackMap(cells, other(focus));
    const threatened: number[] = [];
    for (let i = 0; i < s.board.length; i++) {
      const p = s.board[i];
      if (p && p.side === focus && p.kind !== CORE && att[i]) threatened.push(i);
    }
    const danger: number[] = [];
    for (const side of [0, 1] as Side[]) {
      const c = findCore(cells, side);
      if (c >= 0 && attackMap(cells, other(side))[c]) danger.push(c);
    }
    this.r.threatened = s.phase === 'over' ? [] : threatened;
    this.r.coreDanger = s.phase === 'over' ? [] : danger;
    this.r.hints = settings.hints;
  }

  /* ------------------------------ panel --------------------------------- */

  private renderPanel(): void {
    const s = this.state;
    let content: HTMLElement;
    if (this.busy) {
      content =
        s.phase === 'bid'
          ? this.infoPanel('Revealing bids…', 'Who strikes first?')
          : s.phase === 'move'
            ? this.turnPanel(s)
            : this.infoPanel('', '');
      content.classList.add('quiet');
    } else if (s.phase === 'over') {
      content = h(
        'div',
        { class: 'turn' },
        h('div', { class: 'turn-text' }, h('b', null, 'Game over'), h('span', null, 'Rematch or head home')),
        h('button', { class: 'btn primary', onclick: () => this.showOver(this.state) }, 'Results'),
      );
    } else if (s.phase === 'bid') {
      const b = this.bidder();
      if (b === null) content = this.waitPanel();
      else if (this.d.mode === 'local' && this.revealedFor !== b) content = this.handoffPanel(b);
      else content = this.bidPanel(b);
    } else {
      content = this.turnPanel(s);
    }
    this.panel.replaceChildren(content);
  }

  private infoPanel(title: string, sub: string): HTMLElement {
    return h('div', { class: 'turn' }, h('div', { class: 'turn-text' }, h('b', null, title), h('span', null, sub)));
  }

  private handoffPanel(side: Side): HTMLElement {
    const first = !this.d.locked[other(side)];
    return h(
      'div',
      { class: 'handoff', style: `--c:${color(side)}` },
      h(
        'div',
        { class: 'turn-text' },
        h('b', null, first ? `${this.label(side)} bids first` : `Pass to ${this.label(side)}`),
        h('span', null, first ? `${this.label(other(side))}, look away!` : `${this.label(other(side))}’s bid is locked and hidden.`),
      ),
      h(
        'button',
        {
          class: 'btn primary',
          onclick: () => {
            sfx.tap();
            this.revealedFor = side;
            this.renderPanel();
            this.updateThreats(this.state);
          },
        },
        `Show ${this.label(side)}’s bid`,
      ),
    );
  }

  private waitPanel(): HTMLElement {
    const me = this.d.human[0];
    const opp = other(me);
    const mine = this.myBids[me] ?? this.d.ownBid;
    return h(
      'div',
      { class: 'turn wait', style: `--c:${color(me)}` },
      h('div', { class: 'spinner' }),
      h(
        'div',
        { class: 'turn-text' },
        h('b', null, mine !== null ? `Bid locked: ${mine}⚡` : 'Bid locked'),
        h('span', null, this.d.locked[opp] ? 'Revealing…' : `Waiting for ${this.label(opp)}…`),
      ),
    );
  }

  /** Bid tips: a short pill text plus the full sentence (shown as a tooltip / accessible label). */
  private advice(side: Side): { text: string; full: string; tone: 'danger' | 'gold' | 'info' }[] {
    if (!settings.hints) return [];
    const s = this.state;
    const opp = other(side);
    const cells = toCells(s.board);
    const out: { text: string; full: string; tone: 'danger' | 'gold' | 'info' }[] = [];
    const myCore = findCore(cells, side);
    const oppCore = findCore(cells, opp);
    const oppAtt = attackMap(cells, opp);
    const myAtt = attackMap(cells, side);
    if (myCore >= 0 && oppAtt[myCore]) out.push({ text: 'Core under attack!', full: 'Your Core is under attack: move first or lose it!', tone: 'danger' });
    if (oppCore >= 0 && myAtt[oppCore]) out.push({ text: 'Enemy Core exposed!', full: 'Enemy Core exposed: move first to win!', tone: 'gold' });
    if (s.lastMover === side) out.push({ text: 'Win → double move', full: 'You moved last: win this bid to move twice in a row.', tone: 'gold' });
    else if (s.lastMover === opp) out.push({ text: 'Lose → they go twice', full: `If ${this.label(opp)} wins this bid, they move twice in a row.`, tone: 'info' });
    if (out.length < 2) {
      let mineHit = 0;
      let theirsHit = 0;
      for (let i = 0; i < s.board.length; i++) {
        const p = s.board[i];
        if (!p || p.kind === CORE) continue;
        if (p.side === side && oppAtt[i]) mineHit++;
        if (p.side === opp && myAtt[i]) theirsHit++;
      }
      if (mineHit) out.push({ text: `${mineHit} under attack`, full: `${mineHit} of your pieces under attack.`, tone: 'danger' });
      else if (theirsHit) out.push({ text: `${theirsHit} threatened`, full: `You threaten ${theirsHit} enemy piece${theirsHit > 1 ? 's' : ''}.`, tone: 'info' });
    }
    return out.slice(0, 2);
  }

  private bidPanel(side: Side): HTMLElement {
    const s = this.state;
    const max = s.energy[side];
    const opp = other(side);
    if (this.bidFor !== side) {
      this.bidFor = side;
      this.bidVal = 0;
    }
    this.bidVal = Math.min(this.bidVal, max);
    const num = h('span', { class: 'num' }, String(this.bidVal));
    const explain = h('div', { class: 'bid-explain' });
    const minus = h('button', { class: 'bid-step', 'aria-label': 'Decrease bid' }, '−');
    const plus = h('button', { class: 'bid-step', 'aria-label': 'Increase bid' }, '+');
    const values = [...new Set([0, 1, 2, 3, max].filter((v) => v <= max))];
    const chips = values.map((v) => h('button', { class: 'chip', 'data-v': v }, v === max && v > 3 ? `Max ${v}` : v === max && v > 0 ? `${v} · Max` : String(v)));
    const set = (v: number, quiet = false) => {
      v = Math.max(0, Math.min(max, v));
      if (v !== this.bidVal && !quiet) sfx.tap();
      this.bidVal = v;
      num.textContent = String(v);
      num.classList.remove('bump');
      void num.offsetWidth;
      num.classList.add('bump');
      chips.forEach((c) => c.classList.toggle('on', Number(c.dataset.v) === v));
      minus.toggleAttribute('disabled', v <= 0);
      plus.toggleAttribute('disabled', v >= max);
      const tie = s.edge === side ? 'you hold the Edge, so ties go to you' : `${this.label(opp)} holds the Edge and wins ties`;
      explain.textContent =
        v === 0 ? `Bid 0: keep your energy (${tie}).` : `Win: move first and give ${v}⚡ to ${this.label(opp)}. Lose: you collect their bid.`;
      this.setEnergy(side, max, v);
    };
    minus.addEventListener('click', () => set(this.bidVal - 1));
    plus.addEventListener('click', () => set(this.bidVal + 1));
    chips.forEach((c) => c.addEventListener('click', () => set(Number(c.dataset.v))));
    const lock = h(
      'button',
      {
        class: 'btn primary lock',
        onclick: () => {
          sfx.unlock();
          sfx.lock();
          if (settings.haptics) buzz(12);
          this.myBids[side] = this.bidVal;
          this.setEnergy(side, max, 0);
          this.d.bid(side, this.bidVal);
        },
      },
      'Lock bid',
    );
    const tips = this.advice(side).map((a) => h('div', { class: `advice ${a.tone}`, title: a.full, 'aria-label': a.full }, a.text));
    set(this.bidVal, true);
    return h(
      'div',
      { class: 'bid', style: `--c:${color(side)}` },
      h(
        'div',
        { class: 'bid-head' },
        h('div', { class: 'bid-title' }, this.d.mode === 'local' ? `${this.label(side)}’s bid` : 'Your secret bid'),
        h('div', { class: 'advice-wrap' }, ...tips),
      ),
      h('div', { class: 'bid-row' }, minus, h('div', { class: 'bid-amount' }, num, h('span', { class: 'unit' }, '⚡')), plus, lock),
      h('div', { class: 'chips' }, ...chips),
      explain,
    );
  }

  private turnPanel(s: GameState): HTMLElement {
    const m = s.order[s.step];
    const human = this.isHuman(m);
    const first = s.step === 0;
    const dbl = first && s.lastMover === m;
    const badge = dbl ? '×2' : first ? '1st' : '2nd';
    const title = human ? (this.d.mode === 'local' ? `${this.label(m)}’s move` : 'Your move') : `${this.label(m)} is thinking…`;
    let sub = first ? `Then ${this.says(other(m), 'moves', 'move', true)}` : 'Then a new bid round';
    if (dbl && human) sub = 'Double move: you moved last round too!';
    else if (human && s.round <= 2) sub = 'Tap a piece, then a glowing square (or drag it)';
    const [a, b] = s.order;
    const pill = (side: Side, n: number) =>
      h(
        'div',
        { class: `ord ${s.step === n ? 'now' : s.step > n ? 'done' : ''}`, style: `--c:${color(side)}` },
        h('i', null, String(n + 1)),
        this.label(side),
      );
    return h(
      'div',
      { class: `turn ${human ? 'mine' : 'theirs'}`, style: `--c:${color(m)}` },
      h(
        'div',
        { class: 'turn-main' },
        h('div', { class: `turn-badge ${dbl ? 'double' : ''}` }, badge),
        h('div', { class: 'turn-text' }, h('b', null, title), h('span', null, sub)),
        human ? null : h('div', { class: 'dots' }, h('i'), h('i'), h('i')),
      ),
      h('div', { class: 'order' }, h('span', null, `Round ${s.round} order`), pill(a, 0), h('b', null, '→'), pill(b, 1)),
    );
  }

  private onLocked(side: Side): void {
    if (this.state.phase !== 'bid' || this.busy) {
      this.paintHud(side, this.state);
      return;
    }
    this.paintHud(side, this.state);
    if (!this.isHuman(side)) sfx.lock();
    this.renderPanel();
    this.updateThreats(this.state);
  }

  /* ------------------------------ reveal -------------------------------- */

  private async reveal(ev: Extract<GameEvent, { type: 'reveal' }>, final: GameState): Promise<void> {
    const top = other(this.bottom);
    const w = ev.winner;
    const chip = (s: Side, pos: string) =>
      h(
        'div',
        { class: `rv-chip ${pos}`, style: `--c:${color(s)}` },
        h('div', { class: `rv-face ${s === w ? 'win' : 'lose'}` }, h('b', null, String(ev.bids[s])), h('small', null, this.label(s))),
      );
    const verdictWho = this.d.mode === 'local' ? this.label(w).toUpperCase() : this.isHuman(w) ? 'YOU' : this.label(w).toUpperCase();
    const verdict = `${verdictWho} ${verdictWho === 'YOU' ? 'MOVE' : 'MOVES'} FIRST`;
    const sub = ev.tie
      ? `Tie! Edge decides. Edge passes to ${this.obj(ev.edge)}`
      : ev.paid > 0
        ? `${this.says(w, 'pays', 'pay')} ${ev.paid}⚡ to ${this.obj(other(w))}`
        : 'Free initiative';
    const layer = h(
      'div',
      { class: 'reveal' },
      chip(top, 'rv-top'),
      chip(this.bottom, 'rv-bottom'),
      h('div', { class: 'rv-flash' }),
      h('div', { class: 'rv-verdict', style: `--c:${color(w)}` }, verdict),
      h('div', { class: 'rv-sub' }, sub),
      ev.double ? h('div', { class: 'rv-double' }, '⚡ DOUBLE MOVE ⚡') : null,
    );
    this.fx.append(layer);
    setTimeout(() => sfx.clash(), 360);
    const good = this.d.mode === 'local' || this.isHuman(w);
    setTimeout(() => {
      sfx.reveal(good);
      if (ev.double) sfx.double();
      if (settings.haptics) buzz(ev.double ? [15, 40, 15] : 15);
    }, 620);
    await sleep(1550);
    layer.classList.add('out');
    await sleep(220);
    layer.remove();
    await this.flyEnergy(ev);
    this.hud(0).edge.classList.toggle('on', final.edge === 0);
    this.hud(1).edge.classList.toggle('on', final.edge === 1);
  }

  private async flyEnergy(ev: Extract<GameEvent, { type: 'reveal' }>): Promise<void> {
    const w = ev.winner;
    const l = other(w);
    const before = this.state.energy;
    const paid = ev.paid;
    if (paid <= 0) return;
    const from = this.hud(w).orbs;
    const to = this.hud(l).orbs;
    const flights: Promise<void>[] = [];
    this.setEnergy(w, before[w] - paid);
    sfx.energy();
    for (let k = 0; k < paid; k++) {
      const a = from[before[w] - 1 - k]?.getBoundingClientRect();
      const b = to[before[l] + k]?.getBoundingClientRect();
      if (!a || !b) continue;
      const orb = h('i', { class: 'fly-orb', style: `--c:${color(w)};left:${a.left}px;top:${a.top}px;width:${a.width}px;height:${a.height}px` });
      document.body.append(orb);
      const dx = b.left - a.left;
      const dy = b.top - a.top;
      const bend = (k % 2 ? 1 : -1) * Math.min(90, 30 + Math.abs(dy) * 0.25);
      const anim = orb.animate(
        [
          { transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: `translate(${dx * 0.5 + bend}px, ${dy * 0.5}px) scale(1.8)`, opacity: 1, offset: 0.5 },
          { transform: `translate(${dx}px, ${dy}px) scale(1)`, opacity: 0.9 },
        ],
        { duration: 620, delay: k * 70, easing: 'cubic-bezier(.45,.05,.3,1)', fill: 'forwards' },
      );
      flights.push(
        anim.finished
          .catch(() => undefined)
          .then(() => {
            orb.remove();
            this.setEnergy(l, before[l] + k + 1);
          }),
      );
    }
    await Promise.all(flights);
    this.setEnergy(l, before[l] + paid);
  }

  /* ------------------------------ input --------------------------------- */

  private bindInput(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      sfx.unlock();
      const i = this.r.pick(e.clientX, e.clientY);
      if (i === null) {
        this.clearSelection();
        return;
      }
      const side = this.canMove();
      if (side !== null && this.sel !== null && this.selTargets.includes(i) && this.r.selActive) {
        this.commit(this.sel, i);
        return;
      }
      const p = this.state.board[i];
      if (!p) {
        if (side !== null && this.sel !== null) this.r.deny(i);
        this.clearSelection();
        return;
      }
      if (this.sel === i) {
        this.clearSelection();
        return;
      }
      const active = side !== null && p.side === side;
      this.select(i, active);
      if (active) {
        this.dragFrom = i;
        this.dragStart = { x: e.clientX, y: e.clientY };
        this.dragging = false;
        try {
          c.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (this.dragFrom === null) return;
      if (!this.dragging && Math.hypot(e.clientX - this.dragStart.x, e.clientY - this.dragStart.y) > 8) {
        this.dragging = true;
        this.r.beginDrag(this.dragFrom, e.clientX, e.clientY);
      }
      if (this.dragging) this.r.moveDrag(e.clientX, e.clientY);
    });
    const end = (e: PointerEvent, cancel: boolean) => {
      if (this.dragFrom === null) return;
      const from = this.dragFrom;
      const wasDragging = this.dragging;
      this.dragFrom = null;
      this.dragging = false;
      this.r.endDrag();
      if (!wasDragging || cancel) return;
      const i = this.r.pick(e.clientX, e.clientY);
      if (i !== null && i !== from && this.selTargets.includes(i)) this.commit(from, i);
      else if (i !== null && i !== from) this.r.deny(i);
    };
    c.addEventListener('pointerup', (e) => end(e, false));
    c.addEventListener('pointercancel', (e) => end(e, true));
  }

  private select(i: number, active: boolean): void {
    const p = this.state.board[i];
    if (!p) return;
    this.sel = i;
    this.selTargets = targets(toCells(this.state.board), i);
    this.r.setSelection(i, this.selTargets, p.side, active);
    if (active) sfx.select();
    else sfx.tap();
    if (active && settings.haptics) buzz(6);
  }

  private clearSelection(): void {
    this.sel = null;
    this.selTargets = [];
    this.r.setSelection(null);
  }

  private commit(from: number, to: number): void {
    const side = this.canMove();
    if (side === null) return;
    this.clearSelection();
    if (settings.haptics) buzz(10);
    this.d.move(side, from, to);
  }

  /* ------------------------------ timers -------------------------------- */

  private setDeadline(ms: number | null): void {
    if (ms === null || this.state.phase === 'over') {
      this.deadlineAt = null;
    } else {
      this.deadlineAt = performance.now() + ms;
      this.deadlineTotal = (this.state.phase === 'bid' ? BID_SECONDS : MOVE_SECONDS) * 1000;
    }
    this.tickTimer();
  }

  private tickTimer(): void {
    if (!this.huds) return;
    const s = this.state;
    const left = this.deadlineAt === null ? null : Math.max(0, this.deadlineAt - performance.now());
    for (const side of [0, 1] as Side[]) {
      const H = this.hud(side);
      const show = left !== null && !this.busy && ((s.phase === 'bid' && !this.d.locked[side]) || (s.phase === 'move' && mover(s) === side));
      H.timer.classList.toggle('on', show);
      if (!show || left === null) continue;
      const secs = Math.ceil(left / 1000);
      H.timerText.textContent = String(secs);
      H.timer.style.setProperty('--p', String(left / this.deadlineTotal));
      H.timer.classList.toggle('low', secs <= 5);
      if (this.isHuman(side) && secs <= 5 && secs !== this.lastTick && secs > 0) {
        this.lastTick = secs;
        sfx.tick();
      }
    }
  }

  /* ------------------------------ menus & end --------------------------- */

  private openMenu(): void {
    sfx.tap();
    const live = this.state.phase !== 'over';
    const toggle = (label: string, key: 'sound' | 'haptics' | 'hints') => {
      const input = h('input', { type: 'checkbox', role: 'switch' }) as HTMLInputElement;
      input.checked = settings[key];
      input.addEventListener('change', () => {
        settings[key] = input.checked;
        if (key === 'sound') sfx.enabled = input.checked;
        save();
        this.updateThreats(this.state);
        if (key === 'hints') this.renderPanel();
      });
      return h('label', { class: 'switch' }, h('span', null, label), input, h('i'));
    };
    const m = openModal(
      h(
        'div',
        { class: 'menu' },
        h('h3', null, 'Menu'),
        toggle('Sound', 'sound'),
        toggle('Vibration', 'haptics'),
        toggle('Tactical hints', 'hints'),
        h('button', { class: 'btn ghost', onclick: () => (m.close(), showRules()) }, 'How to play'),
        live && this.d.human.length
          ? h(
              'button',
              {
                class: 'btn danger',
                onclick: async () => {
                  m.close();
                  if (await confirmDialog('Resign?', 'Your opponent wins this game.', 'Resign', true)) {
                    const side = this.d.mode === 'local' ? (mover(this.state) ?? this.bidder() ?? 0) : this.d.human[0];
                    this.d.resign(side);
                  }
                },
              },
              'Resign',
            )
          : null,
        h(
          'button',
          {
            class: 'btn ghost',
            onclick: async () => {
              m.close();
              if (!live || (await confirmDialog('Leave game?', this.d.mode === 'online' ? 'Leaving counts as a loss.' : 'This game will be lost.', 'Leave', true))) {
                this.onExit();
              }
            },
          },
          'Leave game',
        ),
        h('button', { class: 'btn primary', onclick: () => m.close() }, 'Resume'),
      ),
    );
  }

  private showOver(s: GameState): void {
    this.overModal?.close();
    const w = s.winner;
    const local = this.d.mode === 'local';
    const won = w !== null && w !== -1 && this.isHuman(w) && !local;
    let title: string;
    if (w === -1 || w === null) title = 'Draw';
    else if (local) title = `${this.label(w)} wins!`;
    else title = won ? 'Victory!' : 'Defeat';
    const loser = w === 0 || w === 1 ? other(w) : 0;
    const reasons: Record<string, string> = {
      core: w === -1 || w === null ? '' : `${this.label(w)} captured ${local ? `${this.label(loser)}’s` : this.isHuman(loser) ? 'your' : 'the enemy'} Core.`,
      resign: `${this.label(loser)} resigned.`,
      timeout: `${this.label(loser)} ran out of time.`,
      abandon: `${this.label(loser)} left the game.`,
      rounds: 'Round limit reached: decided on material.',
    };
    const st = s.stats;
    const stat = (k: string, a: number, b: number) => h('div', { class: 'stat' }, h('span', null, k), h('b', null, String(a)), h('b', null, String(b)));
    this.overNote = h('div', { class: 'over-note' });
    const glyphSide: Side = w === 0 || w === 1 ? w : this.bottom;
    const rematch = h(
      'button',
      {
        class: 'btn primary',
        onclick: () => {
          sfx.tap();
          this.d.rematch();
          if (this.d.mode === 'online' && this.overNote) this.overNote.textContent = 'Rematch requested. Waiting for opponent…';
        },
      },
      'Rematch',
    );
    this.overModal = openModal(
      h(
        'div',
        { class: `over ${won ? 'won' : ''}`, style: `--c:${color(glyphSide)}` },
        h('img', { class: 'over-glyph', src: iconURL(CORE, glyphSide, 120), alt: '' }),
        h('h2', null, title),
        h('p', null, s.reason ? reasons[s.reason] : ''),
        h('div', { class: 'over-rounds' }, `${s.round} round${s.round === 1 ? '' : 's'}`),
        h(
          'div',
          { class: 'stats' },
          h('div', { class: 'stat-head' }, h('span'), h('b', null, this.label(this.bottom)), h('b', null, this.label(other(this.bottom)))),
          stat('Bids won', st.bidsWon[this.bottom], st.bidsWon[other(this.bottom)]),
          stat('Double moves', st.doubles[this.bottom], st.doubles[other(this.bottom)]),
          stat('Pieces taken', s.captured[this.bottom].length, s.captured[other(this.bottom)].length),
        ),
        this.overNote,
        h('div', { class: 'row' }, h('button', { class: 'btn ghost', onclick: () => this.onExit() }, 'Home'), rematch),
      ),
      { className: 'over-card', onClose: () => (this.overModal = null) },
    );
  }

  private onRematchOffer(): void {
    toast(this.toasts, 'Opponent wants a rematch!', 'good', 2600);
    if (this.overNote) this.overNote.textContent = 'Opponent wants a rematch!';
  }
}

function menuIcon(): HTMLElement {
  return h('span', { class: 'burger' }, h('i'), h('i'), h('i'));
}
