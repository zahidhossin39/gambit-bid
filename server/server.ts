/**
 * Gambit Bid online server.
 *
 * - Serves the built client from ./dist (run `npm run build` first).
 * - WebSocket endpoint at /ws for matchmaking and server-authoritative games:
 *   bids stay secret on the server until both players lock in, and every move
 *   is validated with the shared rules engine.
 *
 * Run: `npm start` (PORT env var, default 8787). No build step: Node 22.18+
 * runs TypeScript directly.
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  newGame,
  resolveBids,
  applyMove,
  endGame,
  randomMove,
  other,
  type GameEvent,
  type GameState,
  type Side,
} from '../src/shared/rules.ts';
import { BID_SECONDS, MOVE_SECONDS, type ClientMsg, type ServerMsg } from '../src/shared/protocol.ts';

const PORT = Number(process.env.PORT) || 8787;
const DIST = resolve(fileURLToPath(new URL('../dist/', import.meta.url)));
const GRACE_MS = 60_000;
const MAX_TIMEOUTS = 3;
const ROOM_TTL_MS = 10 * 60_000;

interface Player {
  ws: WebSocket | null;
  name: string;
  token: string;
  side: Side;
  timeouts: number;
  rematch: boolean;
  grace: ReturnType<typeof setTimeout> | null;
}

interface Room {
  code: string;
  isPrivate: boolean;
  players: Player[];
  state: GameState | null;
  bids: [number | null, number | null];
  timer: ReturnType<typeof setTimeout> | null;
  deadline: number | null;
  touched: number;
}

const rooms = new Map<string, Room>();
const sockets = new Map<WebSocket, { room: Room; player: Player } | null>();
let quickQueue: Room | null = null;

/* ------------------------------ helpers ------------------------------ */

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode(): string {
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += CODE_CHARS[randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}

function cleanName(n: unknown): string {
  const s = typeof n === 'string' ? n.replace(/[\u0000-\u001f\u007f<>]/g, '').trim() : '';
  return s.slice(0, 16) || 'Player';
}

function send(ws: WebSocket | null, msg: ServerMsg): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(room: Room, msg: ServerMsg): void {
  for (const p of room.players) send(p.ws, msg);
}

function playerBySide(room: Room, side: Side): Player {
  return room.players.find((p) => p.side === side)!;
}

function deadlineIn(room: Room): number | null {
  return room.deadline === null ? null : Math.max(0, room.deadline - Date.now());
}

function clearTimer(room: Room): void {
  if (room.timer) clearTimeout(room.timer);
  room.timer = null;
  room.deadline = null;
}

/* ------------------------------ game flow ----------------------------- */

function startGame(room: Room, swap: boolean): void {
  const [a, b] = room.players;
  if (swap) {
    a.side = other(a.side);
    b.side = other(b.side);
  } else {
    const first = randomInt(2) as Side;
    a.side = first;
    b.side = other(first);
  }
  for (const p of room.players) {
    p.timeouts = 0;
    p.rematch = false;
  }
  room.state = newGame(randomInt(2) as Side);
  room.bids = [null, null];
  armTimer(room);
  for (const p of room.players) sendStart(room, p, false);
}

function namesOf(room: Room): [string, string] {
  return [playerBySide(room, 0).name, playerBySide(room, 1).name];
}

function sendStart(room: Room, p: Player, resumed: boolean): void {
  if (!room.state) return;
  send(p.ws, {
    t: 'start',
    code: room.code,
    side: p.side,
    token: p.token,
    names: namesOf(room),
    state: room.state,
    deadlineIn: deadlineIn(room),
    locked: [room.bids[0] !== null, room.bids[1] !== null],
    myBid: room.bids[p.side],
    resumed,
  });
}

function armTimer(room: Room): void {
  clearTimer(room);
  const s = room.state;
  if (!s || s.phase === 'over') return;
  const ms = (s.phase === 'bid' ? BID_SECONDS : MOVE_SECONDS) * 1000;
  room.deadline = Date.now() + ms;
  room.timer = setTimeout(() => onTimeout(room), ms);
}

function commit(room: Room, state: GameState, events: GameEvent[]): void {
  room.state = state;
  room.touched = Date.now();
  if (state.phase === 'bid') room.bids = [null, null];
  armTimer(room);
  broadcast(room, { t: 'update', state, events, deadlineIn: deadlineIn(room) });
}

function timeoutStrike(room: Room, side: Side): boolean {
  const p = playerBySide(room, side);
  p.timeouts++;
  if (p.timeouts >= MAX_TIMEOUTS && room.state) {
    const r = endGame(room.state, other(side), 'timeout');
    commit(room, r.state, r.events);
    return true;
  }
  return false;
}

function onTimeout(room: Room): void {
  const s = room.state;
  if (!s || s.phase === 'over') return;
  if (s.phase === 'bid') {
    for (const side of [0, 1] as Side[]) {
      if (room.bids[side] === null) {
        if (timeoutStrike(room, side)) return;
        room.bids[side] = 0;
      }
    }
    tryResolve(room);
    return;
  }
  const side = s.order[s.step];
  if (timeoutStrike(room, side)) return;
  const m = randomMove(s, side);
  if (m) {
    const r = applyMove(s, side, m.from, m.to);
    commit(room, r.state, r.events);
  }
}

function tryResolve(room: Room): void {
  const s = room.state;
  if (!s || s.phase !== 'bid') return;
  const [a, b] = room.bids;
  if (a === null || b === null) return;
  const r = resolveBids(s, [a, b]);
  commit(room, r.state, r.events);
}

function forfeit(room: Room, side: Side, reason: 'resign' | 'abandon'): void {
  if (!room.state || room.state.phase === 'over') return;
  const r = endGame(room.state, other(side), reason);
  commit(room, r.state, r.events);
}

/* ------------------------------ rooms --------------------------------- */

function makeRoom(isPrivate: boolean): Room {
  const room: Room = {
    code: newCode(),
    isPrivate,
    players: [],
    state: null,
    bids: [null, null],
    timer: null,
    deadline: null,
    touched: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room: Room, ws: WebSocket, name: string): Player {
  const p: Player = {
    ws,
    name: cleanName(name),
    token: randomBytes(16).toString('hex'),
    side: room.players.length ? other(room.players[0].side) : 0,
    timeouts: 0,
    rematch: false,
    grace: null,
  };
  room.players.push(p);
  sockets.set(ws, { room, player: p });
  return p;
}

function destroyRoom(room: Room): void {
  clearTimer(room);
  for (const p of room.players) {
    if (p.grace) clearTimeout(p.grace);
    if (p.ws) sockets.set(p.ws, null);
  }
  rooms.delete(room.code);
  if (quickQueue === room) quickQueue = null;
}

function detach(ws: WebSocket, leaving: boolean): void {
  const link = sockets.get(ws);
  sockets.delete(ws);
  if (!link) return;
  const { room, player } = link;
  if (player.ws !== ws) return;
  player.ws = null;
  if (room.players.length < 2) {
    destroyRoom(room);
    return;
  }
  const opp = room.players.find((p) => p !== player)!;
  const live = room.state && room.state.phase !== 'over';
  if (leaving) {
    if (live) forfeit(room, player.side, 'abandon');
    send(opp.ws, { t: 'opp', status: 'gone' });
    if (!opp.ws) destroyRoom(room);
    else room.players = room.players.filter((p) => p !== player);
    return;
  }
  send(opp.ws, { t: 'opp', status: 'left' });
  if (!opp.ws) {
    destroyRoom(room);
    return;
  }
  player.grace = setTimeout(() => {
    player.grace = null;
    if (player.ws) return;
    if (room.state && room.state.phase !== 'over') forfeit(room, player.side, 'abandon');
    send(opp.ws, { t: 'opp', status: 'gone' });
    room.players = room.players.filter((p) => p !== player);
  }, GRACE_MS);
}

/* ------------------------------ messages ------------------------------ */

function handle(ws: WebSocket, msg: ClientMsg): void {
  const link = sockets.get(ws) ?? null;
  switch (msg.t) {
    case 'quick': {
      if (link) return;
      if (quickQueue && quickQueue.players.length === 1 && quickQueue.players[0].ws) {
        const room = quickQueue;
        quickQueue = null;
        addPlayer(room, ws, msg.name);
        startGame(room, false);
      } else {
        const room = makeRoom(false);
        addPlayer(room, ws, msg.name);
        quickQueue = room;
        send(ws, { t: 'queued' });
      }
      return;
    }
    case 'create': {
      if (link) return;
      const room = makeRoom(true);
      addPlayer(room, ws, msg.name);
      send(ws, { t: 'room', code: room.code });
      return;
    }
    case 'join': {
      if (link) return;
      const room = rooms.get(String(msg.code || '').toUpperCase().trim());
      if (!room || room.players.length !== 1 || room.state) {
        send(ws, { t: 'error', code: 'no-room', msg: 'Room not found or already full.' });
        return;
      }
      if (quickQueue === room) quickQueue = null;
      addPlayer(room, ws, msg.name);
      startGame(room, false);
      return;
    }
    case 'resume': {
      const room = rooms.get(String(msg.code || '').toUpperCase());
      const p = room?.players.find((x) => x.token === msg.token);
      if (!room || !p) {
        send(ws, { t: 'error', code: 'no-resume', msg: 'That game has ended.' });
        return;
      }
      if (p.ws && p.ws !== ws) {
        sockets.delete(p.ws);
        p.ws.close();
      }
      if (p.grace) clearTimeout(p.grace);
      p.grace = null;
      p.ws = ws;
      sockets.set(ws, { room, player: p });
      sendStart(room, p, true);
      const opp = room.players.find((x) => x !== p);
      if (opp) send(opp.ws, { t: 'opp', status: 'back' });
      return;
    }
    case 'bid': {
      if (!link || !link.room.state) return;
      const { room, player } = link;
      const s = room.state!;
      if (s.phase !== 'bid' || room.bids[player.side] !== null) return;
      const amount = Number.isInteger(msg.amount) ? Math.max(0, Math.min(s.energy[player.side], msg.amount)) : 0;
      room.bids[player.side] = amount;
      player.timeouts = 0;
      broadcast(room, { t: 'locked', side: player.side });
      tryResolve(room);
      return;
    }
    case 'move': {
      if (!link || !link.room.state) return;
      const { room, player } = link;
      try {
        const r = applyMove(room.state!, player.side, msg.from, msg.to);
        player.timeouts = 0;
        commit(room, r.state, r.events);
      } catch (e) {
        send(ws, { t: 'error', code: 'illegal', msg: (e as Error).message });
      }
      return;
    }
    case 'resign': {
      if (link) forfeit(link.room, link.player.side, 'resign');
      return;
    }
    case 'rematch': {
      if (!link || !link.room.state || link.room.state.phase !== 'over') return;
      const { room, player } = link;
      if (room.players.length < 2) {
        send(ws, { t: 'opp', status: 'gone' });
        return;
      }
      player.rematch = true;
      const opp = room.players.find((p) => p !== player)!;
      if (opp.rematch) startGame(room, true);
      else send(opp.ws, { t: 'opp', status: 'rematch' });
      return;
    }
    case 'leave': {
      detach(ws, true);
      return;
    }
  }
}

/* ------------------------------ http ---------------------------------- */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url || '/', 'http://x');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    return;
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(DIST, rel));
  if (file !== DIST && !file.startsWith(DIST + sep)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const st = await stat(file);
    if (!st.isFile()) throw new Error('not a file');
    const body = await readFile(file);
    const immutable = rel.startsWith('/assets/');
    res.writeHead(200, {
      'content-type': MIME[extname(file)] || 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
  } catch {
    try {
      const body = await readFile(join(DIST, 'index.html'));
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' }).end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Client not built. Run `npm run build`.');
    }
  }
}

const server = http.createServer((req, res) => {
  void serveStatic(req, res);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const alive = new WeakMap<WebSocket, boolean>();

server.on('upgrade', (req, socket, head) => {
  if (!req.url || !req.url.startsWith('/ws')) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});

wss.on('connection', (ws: WebSocket) => {
  sockets.set(ws, null);
  alive.set(ws, true);
  ws.on('pong', () => alive.set(ws, true));
  ws.on('message', (data) => {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(String(data)) as ClientMsg;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    try {
      handle(ws, msg);
    } catch (e) {
      console.error('handler error', e);
    }
  });
  ws.on('close', () => detach(ws, false));
  ws.on('error', () => ws.terminate());
});

// Heartbeat + stale room sweep.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.get(ws)) {
      ws.terminate();
      continue;
    }
    alive.set(ws, false);
    ws.ping();
  }
  const now = Date.now();
  for (const room of rooms.values()) {
    const anyone = room.players.some((p) => p.ws);
    if (!anyone && now - room.touched > ROOM_TTL_MS) destroyRoom(room);
  }
}, 30_000).unref();

server.listen(PORT, () => {
  console.log(`Gambit Bid server on http://localhost:${PORT}  (ws: /ws)`);
});
