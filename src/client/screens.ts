import { SIZE, CORE, LANCER, ARC, LEAPER, SPARK, NOVA, targets, toCells, idx, type Kind, type Piece, type Side } from '../shared/rules.ts';
import type { Level } from '../shared/ai.ts';
import { h } from './dom.ts';
import { PALETTE, sprite, glow } from './sprites.ts';
import { settings, save } from './store.ts';
import { sfx } from './audio.ts';

/* ------------------------------ hero board ----------------------------- */

const HERO: [number, number, Kind, Side][] = [
  [3, 0, CORE, 1],
  [0, 0, LANCER, 1],
  [6, 1, LANCER, 1],
  [5, 1, ARC, 1],
  [2, 1, LEAPER, 1],
  [1, 1, SPARK, 1],
  [3, 2, SPARK, 1],
  [4, 2, SPARK, 1],
  [3, 6, CORE, 0],
  [6, 6, LANCER, 0],
  [0, 4, LANCER, 0],
  [1, 5, ARC, 0],
  [2, 4, LEAPER, 0],
  [3, 4, SPARK, 0],
  [5, 4, SPARK, 0],
  [4, 3, NOVA, 0],
];

function heroBoard(): HTMLCanvasElement {
  const css = 250;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const px = Math.round(css * dpr);
  const c = h('canvas', { class: 'hero-board', width: px, height: px, style: `width:${css}px;height:${css}px`, 'aria-hidden': 'true' });
  const g = c.getContext('2d')!;
  const pad = px * 0.03;
  const T = (px - pad * 2) / SIZE;
  g.fillStyle = '#080d22';
  g.fillRect(0, 0, px, px);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      g.fillStyle = (x + y) % 2 === 0 ? '#1b264c' : '#10172f';
      g.fillRect(pad + x * T + 1.5, pad + y * T + 1.5, T - 3, T - 3);
    }
  }
  const board: (Piece | null)[] = new Array(SIZE * SIZE).fill(null);
  HERO.forEach(([x, y, kind, side], i) => (board[idx(x, y)] = { id: i, kind, side }));
  // Show the selected Leaper's jump ring.
  const sel = idx(2, 4);
  g.globalCompositeOperation = 'lighter';
  for (const t of targets(toCells(board), sel)) {
    const x = pad + (t % SIZE + 0.5) * T;
    const y = pad + (((t / SIZE) | 0) + 0.5) * T;
    const s = T * (board[t] ? 1.1 : 0.6);
    g.drawImage(glow(board[t] ? '255,255,255' : PALETTE[0].rgb), x - s / 2, y - s / 2, s, s);
  }
  g.globalCompositeOperation = 'source-over';
  g.strokeStyle = PALETTE[0].main;
  g.lineWidth = 2 * dpr;
  g.strokeRect(pad + 2 * T + 3, pad + 4 * T + 3, T - 6, T - 6);
  const size = Math.round(T);
  for (let i = 0; i < board.length; i++) {
    const p = board[i];
    if (!p) continue;
    const spr = sprite(p.kind, p.side, size, p.side === 1);
    const x = pad + ((i % SIZE) + 0.5) * T;
    const y = pad + (((i / SIZE) | 0) + 0.5) * T;
    g.drawImage(spr, x - spr.width / 2, y - spr.height / 2);
  }
  return c;
}

/* ------------------------------ home ----------------------------------- */

export interface HomeActions {
  bot(level: Level): void;
  local(): void;
  online(): void;
  rules(): void;
}

export function homeScreen(a: HomeActions): HTMLElement {
  const levels: Level[] = ['easy', 'normal', 'hard'];
  const seg = h(
    'div',
    { class: 'seg', role: 'radiogroup', 'aria-label': 'Bot difficulty' },
    ...levels.map((l) =>
      h(
        'button',
        {
          class: settings.level === l ? 'on' : '',
          role: 'radio',
          'aria-checked': String(settings.level === l),
          onclick: (e: Event) => {
            e.stopPropagation();
            sfx.unlock();
            sfx.tap();
            settings.level = l;
            save();
            [...seg.children].forEach((b, i) => {
              b.classList.toggle('on', levels[i] === l);
              b.setAttribute('aria-checked', String(levels[i] === l));
            });
          },
        },
        l[0].toUpperCase() + l.slice(1),
      ),
    ),
  );
  const soundBtn = h('button', { class: 'icon-btn small', 'aria-label': 'Toggle sound' }, settings.sound ? '♪' : '✕');
  soundBtn.addEventListener('click', () => {
    settings.sound = !settings.sound;
    sfx.enabled = settings.sound;
    save();
    soundBtn.textContent = settings.sound ? '♪' : '✕';
    sfx.unlock();
    sfx.tap();
  });
  const go = (fn: () => void) => () => {
    sfx.unlock();
    sfx.select();
    fn();
  };
  return h(
    'div',
    { class: 'screen home' },
    h('div', { class: 'home-top' }, h('span', { class: 'ver' }, 'v0.1'), soundBtn),
    h(
      'div',
      { class: 'hero' },
      h('div', { class: 'hero-glow' }),
      h('div', { class: 'hero-stage' }, heroBoard()),
    ),
    h(
      'div',
      { class: 'brand' },
      h('h1', { class: 'logo' }, h('span', { class: 'l1' }, 'GAMBIT'), h('span', { class: 'l2' }, 'BID')),
      h('p', { class: 'tagline' }, 'Outbid. Outthink. Outmove.'),
    ),
    h(
      'nav',
      { class: 'menu-list' },
      h(
        'div',
        { class: 'menu-card primary', role: 'button', tabindex: '0', onclick: go(() => a.bot(settings.level)) },
        h('div', { class: 'mc-text' }, h('b', null, 'Play vs Bot'), h('span', null, 'Sharpen your reads')),
        seg,
      ),
      h(
        'button',
        { class: 'menu-card', onclick: go(a.local) },
        h('div', { class: 'mc-text' }, h('b', null, 'Pass & Play'), h('span', null, '2 players · 1 device')),
        h('span', { class: 'mc-arrow' }, '›'),
      ),
      h(
        'button',
        { class: 'menu-card', onclick: go(a.online) },
        h('div', { class: 'mc-text' }, h('b', null, 'Play Online'), h('span', null, 'Quick match or invite a friend')),
        h('span', { class: 'mc-arrow' }, '›'),
      ),
      h('button', { class: 'btn ghost wide', onclick: go(a.rules) }, 'How to play'),
    ),
  );
}

/* ------------------------------ online lobby --------------------------- */

export interface LobbyActions {
  back(): void;
  quick(name: string): void;
  create(name: string): void;
  join(code: string, name: string): void;
}

export function lobbyScreen(a: LobbyActions, presetCode = ''): { el: HTMLElement; setError(msg: string): void } {
  const name = h('input', {
    class: 'input',
    maxlength: 16,
    placeholder: 'Your name',
    value: settings.name,
    autocomplete: 'nickname',
    'aria-label': 'Your name',
  }) as HTMLInputElement;
  const code = h('input', {
    class: 'input code',
    maxlength: 5,
    placeholder: 'CODE',
    value: presetCode,
    autocapitalize: 'characters',
    spellcheck: 'false',
    'aria-label': 'Room code',
  }) as HTMLInputElement;
  code.addEventListener('input', () => (code.value = code.value.toUpperCase().replace(/[^A-Z0-9]/g, '')));
  const err = h('div', { class: 'lobby-error', role: 'alert' });
  const getName = () => {
    const n = name.value.trim().slice(0, 16);
    settings.name = n;
    save();
    return n || 'Player';
  };
  const tap = (fn: () => void) => () => {
    sfx.unlock();
    sfx.select();
    err.textContent = '';
    fn();
  };
  const el = h(
    'div',
    { class: 'screen lobby' },
    h('header', { class: 'topbar' }, h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: tap(a.back) }, '‹'), h('div', { class: 'round' }, h('b', null, 'Play Online')), h('span', { class: 'spacer' })),
    h(
      'div',
      { class: 'lobby-body' },
      h('label', { class: 'field' }, h('span', null, 'Name'), name),
      h('button', { class: 'btn primary big', onclick: tap(() => a.quick(getName())) }, 'Quick match'),
      h('button', { class: 'btn big', onclick: tap(() => a.create(getName())) }, 'Create private room'),
      h('div', { class: 'divider' }, h('span', null, 'or join a friend')),
      h(
        'div',
        { class: 'join-row' },
        code,
        h(
          'button',
          {
            class: 'btn primary',
            onclick: tap(() => {
              if (code.value.length !== 5) {
                err.textContent = 'Room codes have 5 characters.';
                return;
              }
              a.join(code.value, getName());
            }),
          },
          'Join',
        ),
      ),
      err,
      h('p', { class: 'lobby-note' }, 'Online games use a 25 s bid clock and a 45 s move clock.'),
    ),
  );
  return { el, setError: (m) => (err.textContent = m) };
}

/* ------------------------------ waiting card --------------------------- */

export function waitingCard(onCancel: () => void): {
  el: HTMLElement;
  setText(t: string): void;
  showCode(code: string): void;
} {
  const text = h('p', { class: 'wait-text' }, 'Connecting…');
  const codeBox = h('div', { class: 'code-box' });
  const el = h(
    'div',
    { class: 'waiting' },
    h('div', { class: 'radar' }, h('i'), h('i'), h('i')),
    text,
    codeBox,
    h('button', { class: 'btn ghost', onclick: onCancel }, 'Cancel'),
  );
  return {
    el,
    setText: (t) => (text.textContent = t),
    showCode: (code) => {
      text.textContent = 'Share this code with a friend:';
      const link = `${location.origin}${location.pathname}?room=${code}`;
      const share = h('button', { class: 'btn primary' }, 'Share invite');
      share.addEventListener('click', async () => {
        try {
          if (navigator.share) await navigator.share({ title: 'Gambit Bid', text: `Play Gambit Bid with me! Room ${code}`, url: link });
          else {
            await navigator.clipboard.writeText(link);
            share.textContent = 'Link copied ✓';
          }
        } catch {
          /* cancelled */
        }
      });
      codeBox.replaceChildren(h('div', { class: 'code-big' }, ...code.split('').map((ch) => h('span', null, ch))), share);
    },
  };
}
