import './style.css';
import { $ } from './dom.ts';
import { settings, save } from './store.ts';
import { sfx } from './audio.ts';
import { LocalDriver, OnlineDriver, type Driver } from './drivers.ts';
import { GameView } from './game.ts';
import { homeScreen, lobbyScreen, waitingCard } from './screens.ts';
import { openModal, showRules } from './ui.ts';
import { Net } from './net.ts';

const app = $('#app');
sfx.enabled = settings.sound;

let current: { el: HTMLElement; dispose?: () => void } | null = null;

function show(el: HTMLElement, dispose?: () => void): void {
  const prev = current;
  current = { el, dispose };
  if (prev) {
    prev.dispose?.();
    prev.el.remove();
  }
  app.append(el);
}

function goHome(): void {
  show(
    homeScreen({
      bot: (level) => openGame(new LocalDriver('bot', level, settings.name)),
      local: () => openGame(new LocalDriver('local', settings.level, '')),
      online: () => goLobby(),
      rules: () => showRules(),
    }),
  );
}

function openGame(d: Driver): void {
  const view = new GameView(d);
  view.onExit = () => goHome();
  show(view.root, () => view.dispose());
  view.mount();
  if (!settings.seenRules) {
    settings.seenRules = true;
    save();
    showRules();
  }
}

function goLobby(presetCode = ''): void {
  const lobby = lobbyScreen(
    {
      back: () => goHome(),
      quick: (name) => connect({ t: 'quick', name }, lobby.setError),
      create: (name) => connect({ t: 'create', name }, lobby.setError),
      join: (code, name) => connect({ t: 'join', code, name }, lobby.setError),
    },
    presetCode,
  );
  show(lobby.el);
}

type Opener = { t: 'quick'; name: string } | { t: 'create'; name: string } | { t: 'join'; code: string; name: string };

async function connect(first: Opener, setError: (m: string) => void): Promise<void> {
  const net = new Net();
  let off: () => void = () => {};
  let finished = false;
  const card = waitingCard(() => {
    finished = true;
    off();
    net.close();
    modal.close();
  });
  const modal = openModal(card.el, { dismissable: false });
  try {
    await net.connect();
  } catch {
    modal.close();
    setError('Can’t reach the online server right now. Bot and Pass & Play still work offline.');
    return;
  }
  if (finished) {
    net.close();
    return;
  }
  card.setText(first.t === 'quick' ? 'Finding an opponent…' : first.t === 'create' ? 'Creating room…' : 'Joining room…');
  off = net.on((m) => {
    if (m.t === 'queued') card.setText('Finding an opponent…');
    else if (m.t === 'room') card.showCode(m.code);
    else if (m.t === 'start') {
      finished = true;
      off();
      modal.close();
      openGame(new OnlineDriver(net, m));
    } else if (m.t === 'error') {
      finished = true;
      off();
      net.close();
      modal.close();
      setError(m.msg);
    }
  });
  net.send(first);
}

// Deep link: ?room=CODE opens the lobby with the code filled in.
const room = new URLSearchParams(location.search).get('room');
if (room && /^[A-Za-z0-9]{5}$/.test(room)) {
  history.replaceState(null, '', location.pathname);
  goLobby(room.toUpperCase());
} else {
  goHome();
}

// Offline support (production builds only).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}

// Unlock audio on the very first interaction anywhere.
window.addEventListener('pointerdown', () => sfx.unlock(), { once: true, capture: true });
