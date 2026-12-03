import type { ClientMsg, ServerMsg } from '../shared/protocol.ts';

export function serverURL(): string {
  const env = import.meta.env.VITE_SERVER_URL as string | undefined;
  if (env) return env;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

type Status = 'open' | 'reconnecting' | 'closed';

/** WebSocket wrapper with automatic reconnect + game resume. */
export class Net {
  private ws: WebSocket | null = null;
  private handlers = new Set<(m: ServerMsg) => void>();
  private closedByUser = false;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  resume: { code: string; token: string } | null = null;
  onStatus: ((s: Status) => void) | null = null;
  readonly url: string;

  constructor(url = serverURL()) {
    this.url = url;
  }

  connect(timeoutMs = 8000): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        reject(e);
        return;
      }
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        ws.close();
        reject(new Error('Connection timed out'));
      }, timeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        this.ws = ws;
        this.retry = 0;
        if (this.resume) this.send({ t: 'resume', ...this.resume });
        this.onStatus?.('open');
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      ws.onmessage = (e) => {
        let msg: ServerMsg;
        try {
          msg = JSON.parse(String(e.data)) as ServerMsg;
        } catch {
          return;
        }
        for (const fn of this.handlers) fn(msg);
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (this.ws === ws) this.ws = null;
        if (!settled) {
          settled = true;
          reject(new Error('Could not reach the game server'));
          return;
        }
        if (!this.closedByUser && this.resume) this.scheduleReconnect();
        else this.onStatus?.('closed');
      };
    });
  }

  private scheduleReconnect(): void {
    if (this.retryTimer) return;
    this.onStatus?.('reconnecting');
    const delay = Math.min(10000, 800 * 2 ** this.retry++);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  send(msg: ClientMsg): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  on(fn: (m: ServerMsg) => void): () => void {
    this.handlers.add(fn);
    return () => this.handlers.delete(fn);
  }

  close(): void {
    this.closedByUser = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.ws?.close();
    this.ws = null;
  }
}
