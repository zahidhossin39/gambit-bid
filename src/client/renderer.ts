/**
 * Canvas board renderer.
 *
 * Performance notes:
 * - The board itself (frame, tiles, labels) is pre-rendered into a static layer.
 * - Pieces are cached sprites (see sprites.ts); per frame we only blit.
 * - Particles use pre-rendered glow sprites with additive blending.
 * - Device pixel ratio is capped at 2 to keep fill-rate sane on phones.
 */
import { SIZE, CORE, LEAPER, NOVA, type GameEvent, type Kind, type Piece, type Side } from '../shared/rules.ts';
import { PALETTE, sprite, glow, clearSprites } from './sprites.ts';

type MoveEvent = Extract<GameEvent, { type: 'move' }>;

interface VP {
  id: number;
  kind: Kind;
  side: Side;
  sx: number;
  sy: number;
  scale: number;
  lift: number;
  z: number;
  flash: number;
  moving: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  rgb: string;
  mode: 0 | 1 | 2; // glow | ring | shard
  rot: number;
  vr: number;
  grav: number;
  drag: number;
}

interface Anim {
  t0: number;
  dur: number;
  step: (k: number) => void;
  resolve: () => void;
}

export const ease = {
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  outBack: (t: number) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
};

const TAU = Math.PI * 2;
const MAX_PARTICLES = 420;
const FILES = 'abcdefg';

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

export class BoardRenderer {
  readonly canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private dpr = 1;
  private css = 0;
  private px = 0;
  private pad = 0;
  private tile = 0;
  private flip = false;
  private pieces = new Map<number, VP>();
  private board: readonly (Piece | null)[] = [];
  private staticLayer: HTMLCanvasElement | null = null;
  private particles: Particle[] = [];
  private anims: Anim[] = [];
  private shakeAmt = 0;
  private time = 0;
  private lastT = 0;
  private running = false;
  private ro: ResizeObserver;
  private readonly host: HTMLElement;
  private dragging: { id: number; x: number; y: number } | null = null;
  private hover: number | null = null;
  private readonly reduced: boolean;

  selected: number | null = null;
  targets: number[] = [];
  selSide: Side = 0;
  selActive = false;
  lastMove: { from: number; to: number; side: Side } | null = null;
  threatened: number[] = [];
  coreDanger: number[] = [];
  hints = true;

  /** `host` is the element whose size the board should fill (square, centered). */
  constructor(canvas: HTMLCanvasElement, host: HTMLElement) {
    this.canvas = canvas;
    this.host = host;
    this.g = canvas.getContext('2d', { alpha: true })!;
    this.reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  /* ------------------------------ lifecycle ----------------------------- */

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastT = performance.now();
    requestAnimationFrame(this.frame);
  }

  dispose(): void {
    this.running = false;
    this.ro.disconnect();
    for (const a of this.anims) a.resolve();
    this.anims = [];
  }

  resize(): void {
    const r = this.host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const css = Math.max(160, Math.floor(Math.min(r.width, r.height)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (css === this.css && dpr === this.dpr) return;
    this.css = css;
    this.dpr = dpr;
    this.px = Math.round(css * dpr);
    this.canvas.style.width = `${css}px`;
    this.canvas.style.height = `${css}px`;
    this.canvas.width = this.px;
    this.canvas.height = this.px;
    this.pad = Math.round(this.px * 0.028);
    this.tile = (this.px - this.pad * 2) / SIZE;
    const radius = `${((this.tile * 0.3) / dpr).toFixed(1)}px`;
    this.canvas.style.borderRadius = radius;
    // The canvas's own box (fx/toast layers live there) is size-contained, so size it explicitly.
    const box = this.canvas.parentElement;
    if (box && box !== this.host) {
      box.style.width = `${css}px`;
      box.style.height = `${css}px`;
      box.style.setProperty('--board-r', radius);
    }
    clearSprites();
    this.buildStatic();
    // Snap resting pieces to the new grid.
    this.sync(this.board);
  }

  setFlip(flip: boolean): void {
    if (flip === this.flip) return;
    this.flip = flip;
    this.buildStatic();
    for (const vp of this.pieces.values()) {
      vp.sx = SIZE - 1 - vp.sx;
      vp.sy = SIZE - 1 - vp.sy;
    }
  }

  get bottomSide(): Side {
    return this.flip ? 1 : 0;
  }

  /* ------------------------------ geometry ------------------------------ */

  private cellXY(i: number): [number, number] {
    let x = i % SIZE;
    let y = (i / SIZE) | 0;
    if (this.flip) {
      x = SIZE - 1 - x;
      y = SIZE - 1 - y;
    }
    return [x, y];
  }

  private toPx(sx: number, sy: number): [number, number] {
    return [this.pad + (sx + 0.5) * this.tile, this.pad + (sy + 0.5) * this.tile];
  }

  private centerOf(i: number): [number, number] {
    const [x, y] = this.cellXY(i);
    return this.toPx(x, y);
  }

  /** Board index under a client (CSS) point, or null. */
  pick(clientX: number, clientY: number): number | null {
    const rect = this.canvas.getBoundingClientRect();
    const k = this.px / rect.width;
    const x = (clientX - rect.left) * k - this.pad;
    const y = (clientY - rect.top) * k - this.pad;
    let sx = Math.floor(x / this.tile);
    let sy = Math.floor(y / this.tile);
    if (sx < 0 || sy < 0 || sx >= SIZE || sy >= SIZE) return null;
    if (this.flip) {
      sx = SIZE - 1 - sx;
      sy = SIZE - 1 - sy;
    }
    return sy * SIZE + sx;
  }

  /* ------------------------------ state --------------------------------- */

  sync(board: readonly (Piece | null)[]): void {
    this.board = board;
    const seen = new Set<number>();
    for (let i = 0; i < board.length; i++) {
      const p = board[i];
      if (!p) continue;
      seen.add(p.id);
      const [sx, sy] = this.cellXY(i);
      const vp = this.pieces.get(p.id);
      if (!vp) {
        this.pieces.set(p.id, { id: p.id, kind: p.kind, side: p.side, sx, sy, scale: 1, lift: 0, z: 0, flash: 0, moving: false });
      } else {
        vp.kind = p.kind;
        vp.side = p.side;
        if (!vp.moving) {
          vp.sx = sx;
          vp.sy = sy;
        }
      }
    }
    for (const id of [...this.pieces.keys()]) if (!seen.has(id)) this.pieces.delete(id);
  }

  setSelection(sel: number | null, targets: number[] = [], side: Side = 0, active = false): void {
    this.selected = sel;
    this.targets = targets;
    this.selSide = side;
    this.selActive = active;
  }

  /* ------------------------------ drag ---------------------------------- */

  beginDrag(pieceAt: number, clientX: number, clientY: number): void {
    const p = this.board[pieceAt];
    if (!p) return;
    this.dragging = { id: p.id, x: 0, y: 0 };
    this.moveDrag(clientX, clientY);
  }

  moveDrag(clientX: number, clientY: number): void {
    if (!this.dragging) return;
    const rect = this.canvas.getBoundingClientRect();
    const k = this.px / rect.width;
    this.dragging.x = (clientX - rect.left) * k;
    this.dragging.y = (clientY - rect.top) * k;
    this.hover = this.pick(clientX, clientY);
  }

  endDrag(): void {
    this.dragging = null;
    this.hover = null;
  }

  /* ------------------------------ animation ----------------------------- */

  private tween(dur: number, step: (k: number) => void): Promise<void> {
    if (!this.running) {
      step(1);
      return Promise.resolve();
    }
    return new Promise((resolve) => this.anims.push({ t0: performance.now(), dur: Math.max(1, dur), step, resolve }));
  }

  async animateMove(ev: MoveEvent): Promise<void> {
    const vp = this.pieces.get(ev.pieceId);
    if (!vp) return;
    const [fx, fy] = this.cellXY(ev.from);
    const [tx, ty] = this.cellXY(ev.to);
    const dist = Math.hypot(tx - fx, ty - fy);
    const jump = vp.kind === LEAPER;
    const speed = this.reduced ? 0.6 : 1;
    const dur = (jump ? 400 : 210 + 60 * dist) * speed;
    const victim = ev.capturedId !== null ? this.pieces.get(ev.capturedId) : undefined;
    const rgb = PALETTE[vp.side].rgb;
    let hit = false;
    vp.moving = true;
    vp.z = 5;
    await this.tween(dur, (k) => {
      const e = jump ? ease.inOutCubic(k) : ease.outCubic(k);
      vp.sx = fx + (tx - fx) * e;
      vp.sy = fy + (ty - fy) * e;
      vp.lift = jump ? Math.sin(Math.PI * k) : Math.sin(Math.PI * Math.min(1, k * 1.15)) * 0.28;
      if (k < 0.92 && !this.reduced) this.trail(vp, rgb);
      if (victim && !hit && k >= 0.78) {
        hit = true;
        this.explode(victim);
        this.pieces.delete(victim.id);
      }
    });
    vp.sx = tx;
    vp.sy = ty;
    vp.lift = 0;
    vp.z = 0;
    vp.moving = false;
    if (victim && !hit) {
      this.explode(victim);
      this.pieces.delete(victim.id);
    }
    this.ring(...this.toPx(tx, ty), rgb, this.tile * 0.55, 0.32, 0.6);
    if (ev.promoted) await this.promote(vp);
  }

  private async promote(vp: VP): Promise<void> {
    vp.kind = NOVA;
    vp.flash = 1;
    const [x, y] = this.toPx(vp.sx, vp.sy);
    this.ring(x, y, '255,209,102', this.tile * 1.3, 0.6, 1);
    this.ring(x, y, PALETTE[vp.side].rgb, this.tile * 0.9, 0.45, 1);
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * TAU;
      const sp = this.tile * (1 + Math.random() * 2.5);
      this.emit({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - this.tile, life: 0.8, size: this.tile * 0.28, rgb: '255,220,140', mode: 0, grav: this.tile * 2, drag: 1.5 });
    }
    await this.tween(380, (k) => {
      vp.scale = 1 + 0.32 * Math.sin(Math.PI * k);
    });
    vp.scale = 1;
  }

  private emit(p: Partial<Particle> & { x: number; y: number; life: number; size: number; rgb: string; mode: 0 | 1 | 2 }): void {
    if (this.particles.length >= MAX_PARTICLES) return;
    this.particles.push({ vx: 0, vy: 0, rot: 0, vr: 0, grav: 0, drag: 0, max: p.life, ...p });
  }

  private ring(x: number, y: number, rgb: string, size: number, life: number, alpha = 1): void {
    this.emit({ x, y, life, size, rgb, mode: 1, rot: alpha });
  }

  private trail(vp: VP, rgb: string): void {
    const [x, y] = this.toPx(vp.sx, vp.sy);
    this.emit({
      x: x + (Math.random() - 0.5) * this.tile * 0.15,
      y: y - vp.lift * this.tile * 0.22 + (Math.random() - 0.5) * this.tile * 0.15,
      life: 0.32,
      size: this.tile * 0.55,
      rgb,
      mode: 0,
    });
  }

  private explode(vp: VP): void {
    const [x, y] = this.toPx(vp.sx, vp.sy);
    const rgb = PALETTE[vp.side].rgb;
    const T = this.tile;
    const n = this.reduced ? 10 : 26;
    this.emit({ x, y, life: 0.28, size: T * 2.6, rgb: '255,255,255', mode: 0 });
    this.ring(x, y, rgb, T * 1.25, 0.5);
    this.ring(x, y, '255,255,255', T * 0.8, 0.35, 0.7);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const sp = T * (2 + Math.random() * 4.5);
      this.emit({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - T,
        life: 0.55 + Math.random() * 0.45,
        size: T * (0.09 + Math.random() * 0.12),
        rgb,
        mode: 2,
        rot: Math.random() * TAU,
        vr: (Math.random() - 0.5) * 18,
        grav: T * 5,
        drag: 2.2,
      });
    }
    for (let i = 0; i < n * 0.6; i++) {
      const a = Math.random() * TAU;
      const sp = T * (1 + Math.random() * 3);
      this.emit({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.45, size: T * 0.3, rgb, mode: 0, drag: 3 });
    }
    if (!this.reduced) this.shakeAmt = T * 0.07;
  }

  /** Victory burst on a square. */
  celebrate(at: number, side: Side): void {
    const [x, y] = this.centerOf(at);
    const T = this.tile;
    const cols = [PALETTE[side].rgb, '255,209,102', '255,255,255'];
    for (let w = 0; w < 3; w++) this.ring(x, y, cols[w], T * (2 + w * 1.4), 0.7 + w * 0.25, 0.9);
    const n = this.reduced ? 30 : 110;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const sp = T * (2 + Math.random() * 7);
      this.emit({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - T * 2,
        life: 0.9 + Math.random() * 0.9,
        size: T * (0.1 + Math.random() * 0.14),
        rgb: cols[i % 3],
        mode: i % 2 ? 2 : 0,
        rot: Math.random() * TAU,
        vr: (Math.random() - 0.5) * 14,
        grav: T * 4,
        drag: 1.4,
      });
    }
    this.shakeAmt = T * 0.12;
  }

  /** Small "nope" pulse on a square. */
  deny(at: number): void {
    const [x, y] = this.centerOf(at);
    this.ring(x, y, '255,77,109', this.tile * 0.7, 0.3, 0.8);
  }

  /* ------------------------------ frame loop ---------------------------- */

  private frame = (now: number): void => {
    if (!this.running) return;
    const dt = Math.min(0.05, Math.max(0, (now - this.lastT) / 1000));
    this.lastT = now;
    this.time += dt;
    for (let i = this.anims.length - 1; i >= 0; i--) {
      const a = this.anims[i];
      const k = Math.min(1, (now - a.t0) / a.dur);
      a.step(k);
      if (k >= 1) {
        this.anims.splice(i, 1);
        a.resolve();
      }
    }
    this.stepParticles(dt);
    this.draw(dt);
    requestAnimationFrame(this.frame);
  };

  private stepParticles(dt: number): void {
    const ps = this.particles;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.life -= dt;
      if (p.life <= 0) {
        ps[i] = ps[ps.length - 1];
        ps.pop();
        continue;
      }
      if (p.drag) {
        const f = Math.exp(-p.drag * dt);
        p.vx *= f;
        p.vy *= f;
      }
      p.vy += p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
    }
  }

  private buildStatic(): void {
    if (!this.px) return;
    const P = this.px;
    const T = this.tile;
    const pad = this.pad;
    const c = document.createElement('canvas');
    c.width = c.height = P;
    const g = c.getContext('2d')!;
    const top = PALETTE[this.flip ? 0 : 1];
    const bottom = PALETTE[this.flip ? 1 : 0];
    const R = T * 0.3;
    const inner = Math.max(1, this.dpr * 0.75);

    // Frame body (the outer glow is a CSS box-shadow, so it is never clipped).
    roundRect(g, inner, inner, P - inner * 2, P - inner * 2, R);
    const body = g.createLinearGradient(0, 0, 0, P);
    body.addColorStop(0, '#0a1028');
    body.addColorStop(1, '#070b1d');
    g.fillStyle = body;
    g.fill();

    // Tiles.
    const inset = Math.max(1, T * 0.04);
    for (let sy = 0; sy < SIZE; sy++) {
      for (let sx = 0; sx < SIZE; sx++) {
        const x0 = pad + sx * T;
        const y0 = pad + sy * T;
        const light = (sx + sy) % 2 === 0;
        const tg = g.createLinearGradient(x0, y0, x0 + T * 0.4, y0 + T);
        if (light) {
          tg.addColorStop(0, '#1d2850');
          tg.addColorStop(1, '#141c3b');
        } else {
          tg.addColorStop(0, '#121a37');
          tg.addColorStop(1, '#0d132b');
        }
        roundRect(g, x0 + inset, y0 + inset, T - inset * 2, T - inset * 2, T * 0.16);
        g.fillStyle = tg;
        g.fill();
        g.lineWidth = Math.max(1, this.dpr * 0.75);
        g.strokeStyle = light ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.03)';
        g.stroke();
      }
    }

    // Home-zone tints.
    const zone = (y: number, rgb: string, dir: 1 | -1) => {
      const grad = g.createLinearGradient(0, y, 0, y + dir * T * 2);
      grad.addColorStop(0, `rgba(${rgb},0.11)`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = grad;
      g.fillRect(pad, Math.min(y, y + dir * T * 2), T * SIZE, T * 2);
    };
    zone(pad, top.rgb, 1);
    zone(pad + T * SIZE, bottom.rgb, -1);

    // Frame stroke: top side colour fading to bottom side colour.
    const fg = g.createLinearGradient(0, 0, 0, P);
    fg.addColorStop(0, top.main);
    fg.addColorStop(0.5, 'rgba(150,160,255,0.35)');
    fg.addColorStop(1, bottom.main);
    g.lineWidth = Math.max(1.5, this.dpr * 1.4);
    g.strokeStyle = fg;
    roundRect(g, inner, inner, P - inner * 2, P - inner * 2, R);
    g.stroke();

    // Coordinates.
    g.font = `600 ${Math.round(T * 0.15)}px system-ui, sans-serif`;
    g.fillStyle = 'rgba(190,200,255,0.28)';
    g.textBaseline = 'alphabetic';
    for (let s = 0; s < SIZE; s++) {
      const file = this.flip ? FILES[SIZE - 1 - s] : FILES[s];
      g.textAlign = 'right';
      g.fillText(file, pad + (s + 1) * T - T * 0.1, pad + SIZE * T - T * 0.08);
      const rank = this.flip ? s + 1 : SIZE - s;
      g.textAlign = 'left';
      g.fillText(String(rank), pad + T * 0.08, pad + s * T + T * 0.22);
    }
    this.staticLayer = c;
  }

  private tileFill(i: number, fill: string, stroke: string | null): void {
    const g = this.g;
    const T = this.tile;
    const [sx, sy] = this.cellXY(i);
    const x0 = this.pad + sx * T;
    const y0 = this.pad + sy * T;
    const ins = T * 0.06;
    roundRect(g, x0 + ins, y0 + ins, T - ins * 2, T - ins * 2, T * 0.15);
    g.fillStyle = fill;
    g.fill();
    if (stroke) {
      g.lineWidth = Math.max(1.5, T * 0.035);
      g.strokeStyle = stroke;
      g.stroke();
    }
  }

  private brackets(i: number, color: string): void {
    const g = this.g;
    const T = this.tile;
    const [sx, sy] = this.cellXY(i);
    const x0 = this.pad + sx * T + T * 0.1;
    const y0 = this.pad + sy * T + T * 0.1;
    const w = T * 0.8;
    const L = T * 0.22;
    g.lineWidth = Math.max(2, T * 0.05);
    g.lineCap = 'round';
    g.strokeStyle = color;
    g.beginPath();
    g.moveTo(x0, y0 + L);
    g.lineTo(x0, y0);
    g.lineTo(x0 + L, y0);
    g.moveTo(x0 + w - L, y0);
    g.lineTo(x0 + w, y0);
    g.lineTo(x0 + w, y0 + L);
    g.moveTo(x0 + w, y0 + w - L);
    g.lineTo(x0 + w, y0 + w);
    g.lineTo(x0 + w - L, y0 + w);
    g.moveTo(x0 + L, y0 + w);
    g.lineTo(x0, y0 + w);
    g.lineTo(x0, y0 + w - L);
    g.stroke();
  }

  private blitGlow(rgb: string, x: number, y: number, s: number, alpha: number): void {
    const g = this.g;
    g.globalAlpha = alpha;
    g.drawImage(glow(rgb), x - s / 2, y - s / 2, s, s);
  }

  private draw(dt: number): void {
    const g = this.g;
    const T = this.tile;
    const t = this.time;
    let ox = 0;
    let oy = 0;
    if (this.shakeAmt > 0.4) {
      ox = (Math.random() * 2 - 1) * this.shakeAmt;
      oy = (Math.random() * 2 - 1) * this.shakeAmt;
      this.shakeAmt *= Math.exp(-dt * 14);
    } else this.shakeAmt = 0;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, this.px, this.px);
    g.setTransform(1, 0, 0, 1, ox, oy);
    if (this.staticLayer) g.drawImage(this.staticLayer, 0, 0);

    // Last move.
    if (this.lastMove) {
      const rgb = PALETTE[this.lastMove.side].rgb;
      this.tileFill(this.lastMove.from, `rgba(${rgb},0.08)`, `rgba(${rgb},0.25)`);
      this.tileFill(this.lastMove.to, `rgba(${rgb},0.16)`, `rgba(${rgb},0.5)`);
    }

    // Threat hints.
    if (this.hints) {
      const pulse = 0.6 + 0.35 * Math.sin(t * 5);
      for (const i of this.threatened) this.brackets(i, `rgba(255,77,109,${pulse})`);
      if (this.coreDanger.length) {
        g.globalCompositeOperation = 'lighter';
        for (const i of this.coreDanger) {
          const [cx, cy] = this.centerOf(i);
          this.blitGlow('255,50,90', cx, cy, T * (1.9 + 0.2 * Math.sin(t * 6)), 0.5 + 0.25 * Math.sin(t * 6));
        }
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = 1;
      }
    }

    // Selection + targets.
    if (this.selected !== null) {
      const col = PALETTE[this.selSide];
      this.tileFill(this.selected, `rgba(${col.rgb},0.22)`, `rgba(${col.rgb},${this.selActive ? 0.95 : 0.6})`);
      for (const ti of this.targets) {
        const [cx, cy] = this.centerOf(ti);
        const hovered = this.hover === ti;
        if (this.board[ti]) {
          this.brackets(ti, this.selActive ? (hovered ? '#fff' : 'rgba(255,255,255,0.9)') : `rgba(${col.rgb},0.7)`);
        } else {
          if (hovered) this.tileFill(ti, `rgba(${col.rgb},0.18)`, null);
          const s = T * 0.62 * (1 + 0.1 * Math.sin(t * 5 + ti));
          g.globalCompositeOperation = 'lighter';
          this.blitGlow(col.rgb, cx, cy, s, this.selActive ? 0.85 : 0.45);
          g.globalCompositeOperation = 'source-over';
          g.globalAlpha = 1;
          g.fillStyle = this.selActive ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.5)';
          g.beginPath();
          g.arc(cx, cy, T * 0.06, 0, TAU);
          g.fill();
        }
      }
    }

    // Pieces.
    const list = [...this.pieces.values()].sort((a, b) => a.z - b.z || a.sy - b.sy);
    const dragId = this.dragging ? this.dragging.id : -1;
    for (const vp of list) {
      if (vp.id === dragId) {
        g.globalAlpha = 0.28;
        this.drawPiece(vp, dt, null);
        g.globalAlpha = 1;
        continue;
      }
      this.drawPiece(vp, dt, null);
    }

    // Particles (additive).
    g.globalCompositeOperation = 'lighter';
    for (const p of this.particles) {
      const a = p.life / p.max;
      if (p.mode === 0) {
        this.blitGlow(p.rgb, p.x, p.y, p.size * (0.55 + 0.45 * a), a);
      } else if (p.mode === 1) {
        const k = 1 - a;
        g.globalAlpha = 1;
        g.strokeStyle = `rgba(${p.rgb},${(1 - k) * 0.9 * (p.rot || 1)})`;
        g.lineWidth = Math.max(1, T * 0.07 * (1 - k));
        g.beginPath();
        g.arc(p.x, p.y, p.size * (0.15 + 0.85 * ease.outCubic(k)), 0, TAU);
        g.stroke();
      } else {
        g.globalAlpha = Math.min(1, a * 1.4);
        g.fillStyle = `rgb(${p.rgb})`;
        const c = Math.cos(p.rot);
        const s = Math.sin(p.rot);
        g.setTransform(c, s, -s, c, p.x + ox, p.y + oy);
        g.fillRect(-p.size / 2, -p.size / 5, p.size, p.size / 2.5);
        g.setTransform(1, 0, 0, 1, ox, oy);
      }
    }
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;

    // Dragged piece on top.
    if (this.dragging) {
      const vp = this.pieces.get(this.dragging.id);
      if (vp) this.drawPiece(vp, dt, [this.dragging.x - ox, this.dragging.y - oy - T * 0.25]);
    }
  }

  private drawPiece(vp: VP, dt: number, at: [number, number] | null): void {
    const g = this.g;
    const T = this.tile;
    const size = Math.round(T);
    const spr = sprite(vp.kind, vp.side, size, vp.side !== this.bottomSide);
    const lifted = at ? 1 : vp.lift;
    const [cx, cy] = at ?? this.toPx(vp.sx, vp.sy);
    const sc = vp.scale * (1 + lifted * 0.16);
    const S = spr.width * sc;
    const rise = at ? 0 : lifted * T * 0.24;
    const baseAlpha = g.globalAlpha;

    if (lifted > 0.05 && !at) {
      g.globalAlpha = baseAlpha * 0.4 * lifted;
      g.drawImage(glow('0,0,0'), cx - T * 0.45, cy + T * 0.05, T * 0.9, T * 0.5);
      g.globalAlpha = baseAlpha;
    }
    g.drawImage(spr, cx - S / 2, cy - S / 2 - rise, S, S);

    if (vp.kind === CORE && baseAlpha > 0.5) {
      const rgb = PALETTE[vp.side].rgb;
      g.globalCompositeOperation = 'lighter';
      for (let k = 0; k < 2; k++) {
        const a = this.time * 1.7 + k * Math.PI + vp.side;
        const x = cx + Math.cos(a) * T * 0.47 * sc;
        const y = cy - rise + Math.sin(a) * T * 0.2 * sc;
        this.blitGlow(rgb, x, y, T * 0.24, 0.9);
      }
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = baseAlpha;
    }
    if (vp.flash > 0) {
      g.globalCompositeOperation = 'lighter';
      this.blitGlow('255,255,255', cx, cy - rise, T * 1.4, vp.flash);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = baseAlpha;
      vp.flash = Math.max(0, vp.flash - dt * 2.2);
    }
  }
}
