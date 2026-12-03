import { CORE, LANCER, ARC, LEAPER, SPARK, NOVA, type Kind } from '../shared/rules.ts';
import { h } from './dom.ts';
import { iconURL } from './sprites.ts';
import { sfx } from './audio.ts';

export interface ModalHandle {
  el: HTMLElement;
  close: () => void;
}

/** Centered card modal over everything. */
export function openModal(content: HTMLElement, opts: { dismissable?: boolean; className?: string; onClose?: () => void } = {}): ModalHandle {
  const card = h('div', { class: `card ${opts.className ?? ''}`, role: 'dialog', 'aria-modal': 'true' }, content);
  const el = h('div', { class: 'modal' }, card);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    el.classList.add('out');
    setTimeout(() => el.remove(), 220);
    opts.onClose?.();
  };
  if (opts.dismissable !== false) {
    el.addEventListener('pointerdown', (e) => {
      if (e.target === el) close();
    });
  }
  document.body.append(el);
  return { el, close };
}

export function confirmDialog(title: string, text: string, ok = 'Confirm', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v: boolean) => {
      if (answered) return;
      answered = true;
      m.close();
      resolve(v);
    };
    const m = openModal(
      h(
        'div',
        { class: 'confirm' },
        h('h3', null, title),
        h('p', null, text),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn ghost', onclick: () => done(false) }, 'Cancel'),
          h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => done(true) }, ok),
        ),
      ),
      { onClose: () => done(false) },
    );
  });
}

export function toast(layer: HTMLElement, msg: string, tone: 'info' | 'warn' | 'good' = 'info', ms = 1900): void {
  const t = h('div', { class: `toast ${tone}` }, msg);
  layer.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 300);
}

const PIECES: { kind: Kind; name: string; text: string }[] = [
  { kind: CORE, name: 'Core', text: 'Steps 1 square in any direction. Lose it and you lose the game.' },
  { kind: LANCER, name: 'Lancer', text: 'Slides up to 3 squares straight (up, down, left, right).' },
  { kind: ARC, name: 'Arc', text: 'Slides up to 3 squares diagonally.' },
  { kind: LEAPER, name: 'Leaper', text: 'Jumps to any square exactly 2 away, over anything.' },
  { kind: SPARK, name: 'Spark', text: 'Steps 1 forward or diagonally forward. Reaching the far row turns it into a Nova.' },
  { kind: NOVA, name: 'Nova', text: 'Slides up to 3 squares in any direction.' },
];

function slide(title: string, body: (HTMLElement | string)[], art?: HTMLElement): HTMLElement {
  return h('section', { class: 'slide' }, art ?? null, h('h3', null, title), ...body.map((b) => (typeof b === 'string' ? h('p', null, b) : b)));
}

function bidArt(): HTMLElement {
  return h(
    'div',
    { class: 'art-bids' },
    h('div', { class: 'art-chip', style: '--c: var(--aurora)' }, h('b', null, '3'), h('small', null, 'You')),
    h('div', { class: 'art-vs' }, 'vs'),
    h('div', { class: 'art-chip lose', style: '--c: var(--ember)' }, h('b', null, '2'), h('small', null, 'Rival')),
  );
}

function orderArt(): HTMLElement {
  const step = (label: string, side: 'aurora' | 'ember', extra = '') =>
    h('div', { class: `art-step ${side} ${extra}` }, label);
  return h(
    'div',
    { class: 'art-order' },
    h('div', { class: 'art-round' }, h('small', null, 'Round 1'), step('Rival', 'ember'), step('You', 'aurora', 'hot')),
    h('div', { class: 'art-round' }, h('small', null, 'Round 2'), step('You', 'aurora', 'hot'), step('Rival', 'ember')),
  );
}

/** Rules as a swipeable carousel. */
export function showRules(onDone?: () => void): ModalHandle {
  const pieceList = h(
    'div',
    { class: 'piece-list' },
    ...PIECES.map((p) =>
      h(
        'div',
        { class: 'piece-row' },
        h('img', { src: iconURL(p.kind, 0, 56), alt: '', width: 40, height: 40 }),
        h('div', null, h('b', null, p.name), h('span', null, p.text)),
      ),
    ),
  );
  const coreArt = h(
    'div',
    { class: 'art-cores' },
    h('img', { src: iconURL(CORE, 0, 96), alt: '' }),
    h('span', { class: 'art-x' }, '⟷'),
    h('img', { src: iconURL(CORE, 1, 96), alt: '' }),
  );
  const slides = [
    slide('Capture the Core', ['Each side has one Core. Capture the enemy Core to win.', 'The board is open: nothing is hidden except your bid.'], coreArt),
    slide(
      'Bid for the first move',
      [
        'Every round, both players secretly bid energy ⚡. The higher bid moves first.',
        h('p', { class: 'em' }, 'The winner pays their bid to the opponent, so energy you spend makes them stronger.'),
        'Tie? The ◆ Edge holder wins, then the Edge passes to the other player.',
      ],
      bidArt(),
    ),
    slide(
      'Both move, every round',
      [
        'After the bid, the winner moves, then the other player moves.',
        h('p', { class: 'em' }, 'Win a bid right after moving last and you get a DOUBLE MOVE: two moves in a row.'),
      ],
      orderArt(),
    ),
    slide('Know your pieces', ['The symbol on each piece shows how it moves.', pieceList]),
    slide('Read the board', [
      'Tap any piece, even your rival’s, to preview its moves.',
      'Red brackets mark your pieces under attack. A red glow means a Core is in danger.',
      'Ask yourself every round: what happens if they move first?',
    ]),
  ];
  const track = h('div', { class: 'slides' }, ...slides);
  const dots = h('div', { class: 'dots' }, ...slides.map((_, i) => h('i', { 'data-i': i })));
  let i = 0;
  const next = h('button', { class: 'btn primary' }, 'Next');
  const prev = h('button', { class: 'btn ghost' }, 'Back');
  const go = (n: number) => {
    i = Math.max(0, Math.min(slides.length - 1, n));
    track.style.transform = `translateX(${-i * 100}%)`;
    [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
    prev.style.visibility = i === 0 ? 'hidden' : 'visible';
    next.textContent = i === slides.length - 1 ? 'Let’s play' : 'Next';
  };
  // Swipe support.
  let sx = 0;
  track.addEventListener('pointerdown', (e) => (sx = e.clientX));
  track.addEventListener('pointerup', (e) => {
    const dx = e.clientX - sx;
    if (Math.abs(dx) > 40) go(i + (dx < 0 ? 1 : -1));
  });
  const m = openModal(
    h(
      'div',
      { class: 'rules' },
      h('div', { class: 'rules-viewport' }, track),
      dots,
      h('div', { class: 'row' }, prev, next),
    ),
    { className: 'wide', onClose: onDone },
  );
  next.addEventListener('click', () => {
    sfx.tap();
    if (i === slides.length - 1) m.close();
    else go(i + 1);
  });
  prev.addEventListener('click', () => {
    sfx.tap();
    go(i - 1);
  });
  go(0);
  return m;
}
