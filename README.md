# Gambit Bid

A fast two-player tactics duel for phone and web. Every round, both players **secretly bid energy** for the right to move first. Then you outthink your rival on a 7×7 board.

- **Play vs Bot** (Easy / Normal / Hard), **Pass & Play** on one device, or **Online** (quick match or a private room code / invite link).
- The whole client is about **35 KB gzipped**. It uses no frameworks, and the game has no image or audio files: the pieces are drawn procedurally on a Canvas and the sounds are synthesized with WebAudio.
- It installs as a PWA, and Bot and Pass & Play work offline.

## How to play

| | |
|---|---|
| **Goal** | Capture the enemy **Core**. If 50 rounds pass with no capture, the player with more material on the board wins. |
| **Energy** | Each player starts with 5⚡. Energy never leaves the game (10⚡ in total). |
| **Bid** | Both players secretly pick a bid, then the bids are revealed together. The **higher bid moves first** and **pays its bid to the other player**. |
| **Edge** | Wins tied bids, then passes to the other player. |
| **Round** | Both players move once, starting with the bid winner. If you moved last and then win the next bid, you get a **double move**. |

| Piece | Moves |
|---|---|
| Core | 1 step in any direction. Lose it and you lose. |
| Lancer | Slides up to 3 squares straight (orthogonally). |
| Arc | Slides up to 3 squares diagonally. |
| Leaper | Jumps to any square exactly 2 away, over other pieces. |
| Spark | 1 step forward or diagonally forward. Becomes a **Nova** on the far row. |
| Nova | Slides up to 3 squares in any direction. |

The emblem on each piece shows how it moves. Tap or drag to move. Tap an enemy piece to preview its reach.

## Run it

Requires **Node 22.18+**. The server runs TypeScript directly, so it needs no build step.

```bash
npm install
npm run dev:server   # game server on :8787 (WebSocket at /ws)
npm run dev          # Vite dev server on :5173; proxies /ws to :8787
```

Open http://localhost:5173. Bot and Pass & Play also work without the game server.

## Build & deploy

**One process.** The Node server also serves the built client:

```bash
npm run build
PORT=8080 npm start   # http://localhost:8080; health check at /healthz
```

Put it behind any HTTPS proxy that forwards WebSockets.

**Render (free).** `render.yaml` sets up one free web service that builds the client and runs the server, so the page and online play share one address. `.node-version` pins Node 22. In Render, choose **New > Blueprint**, pick this repo and the branch that holds `render.yaml`, then **Apply**. The game is then live at `https://gambit-bid.onrender.com` (or a similar name if that one is taken). On the free plan the service sleeps after 15 minutes with no players and takes about a minute to wake on the next visit, and open rooms are lost when it sleeps or redeploys.

**Static hosting.** The build uses relative paths, so `dist/` works from any subfolder, such as GitHub Pages. Point the client at a separately hosted game server when you build:

```bash
VITE_SERVER_URL=wss://your-game-server.example.com/ws npm run build
```

## Online play

- The server decides everything. Bids stay hidden until both are locked, and every move is validated.
- **Clocks:** 25 s to bid, 45 s to move. When time runs out you bid 0 or make a random move; the third timeout forfeits the game.
- **Disconnects:** the client reconnects automatically, and a player has 60 s to return before the game is forfeited.
- **Private rooms:** 5-letter codes, shareable as links of the form `?room=CODE`. After a game, both players can accept a rematch, which swaps sides.

## Develop

```bash
npm test          # rules engine + AI tests (node:test)
npm run typecheck
```

```
src/shared/   rules.ts (pure engine), ai.ts (bot search), protocol.ts (client/server messages)
src/client/   game.ts (game screen), renderer.ts (Canvas board), sprites.ts, screens.ts, drivers.ts, net.ts, audio.ts …
server/       server.ts (rooms, matchmaking, clocks, static files)
tests/        rules.test.ts, ai.test.ts
```

The bot runs in a Web Worker: alpha-beta search with iterative deepening, plus a bidding model that weighs what moving first is worth against the energy it costs.
