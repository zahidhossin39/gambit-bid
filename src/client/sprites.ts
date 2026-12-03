/**
 * Procedural piece art. Every token is drawn once per size into an offscreen
 * canvas (glow, rim, gloss, emblem) and then blitted, so the expensive canvas
 * effects (shadowBlur, gradients) never run per frame.
 *
 * The emblem on each piece shows how it moves.
 */
import { CORE, LANCER, ARC, LEAPER, SPARK, NOVA, type Kind, type Side } from '../shared/rules.ts';

export interface SideColors {
  main: string;
  deep: string;
  light: string;
  rgb: string;
}

export const PALETTE: readonly [SideColors, SideColors] = [
  { main: '#38e1ff', deep: '#2f6bff', light: '#dcfbff', rgb: '56,225,255' }, // Aurora
  { main: '#ff4f9a', deep: '#ff8a3d', light: '#ffe2ef', rgb: '255,79,154' }, // Ember
];

/** Sprite canvas edge = token size * PAD (room for glow). */
export const PAD = 1.7;

const cache = new Map<string, HTMLCanvasElement>();

export function clearSprites(): void {
  cache.clear();
}

/** `down` flips directional emblems (Sparks) to point down the screen. */
export function sprite(kind: Kind, side: Side, size: number, down = false): HTMLCanvasElement {
  const key = `${kind}|${side}|${size}|${down && kind === SPARK ? 1 : 0}`;
  let c = cache.get(key);
  if (!c) {
    c = drawToken(kind, side, size, down && kind === SPARK);
    cache.set(key, c);
  }
  return c;
}

const TAU = Math.PI * 2;

function drawToken(kind: Kind, side: Side, size: number, down: boolean): HTMLCanvasElement {
  const S = Math.ceil(size * PAD);
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d')!;
  const cx = S / 2;
  const cy = S / 2;
  const col = PALETTE[side];
  const isCore = kind === CORE;
  const r = size * (isCore ? 0.4 : 0.35);

  // Contact shadow.
  const sh = g.createRadialGradient(cx, cy + r * 0.62, 0, cx, cy + r * 0.62, r * 1.2);
  sh.addColorStop(0, 'rgba(0,0,0,0.55)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = sh;
  g.beginPath();
  g.ellipse(cx, cy + r * 0.62, r * 1.2, r * 0.6, 0, 0, TAU);
  g.fill();

  // Body with coloured outer glow.
  const body = g.createRadialGradient(cx - r * 0.35, cy - r * 0.45, r * 0.05, cx, cy, r);
  body.addColorStop(0, '#34406a');
  body.addColorStop(0.55, '#151c38');
  body.addColorStop(1, '#090d1d');
  g.save();
  g.shadowColor = `rgba(${col.rgb},0.8)`;
  g.shadowBlur = size * 0.24;
  g.beginPath();
  g.arc(cx, cy, r, 0, TAU);
  g.fillStyle = body;
  g.fill();
  g.restore();

  // Inner tint, so each side reads at a glance.
  const tint = g.createRadialGradient(cx, cy + r * 0.3, 0, cx, cy, r);
  tint.addColorStop(0, `rgba(${col.rgb},0.28)`);
  tint.addColorStop(1, `rgba(${col.rgb},0.02)`);
  g.fillStyle = tint;
  g.beginPath();
  g.arc(cx, cy, r, 0, TAU);
  g.fill();

  // Rim.
  const rim = g.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  rim.addColorStop(0, col.light);
  rim.addColorStop(0.4, col.main);
  rim.addColorStop(1, col.deep);
  g.lineWidth = Math.max(1.5, size * 0.05);
  g.strokeStyle = rim;
  g.beginPath();
  g.arc(cx, cy, r, 0, TAU);
  g.stroke();

  // Fine inner ring.
  g.lineWidth = Math.max(1, size * 0.014);
  g.strokeStyle = `rgba(${col.rgb},0.35)`;
  g.beginPath();
  g.arc(cx, cy, r * 0.8, 0, TAU);
  g.stroke();

  if (isCore) {
    g.lineWidth = Math.max(1, size * 0.02);
    g.strokeStyle = `rgba(255,255,255,0.55)`;
    g.setLineDash([size * 0.05, size * 0.045]);
    g.beginPath();
    g.arc(cx, cy, r * 1.17, 0, TAU);
    g.stroke();
    g.setLineDash([]);
  }

  // Gloss.
  const gloss = g.createLinearGradient(cx, cy - r, cx, cy - r * 0.05);
  gloss.addColorStop(0, 'rgba(255,255,255,0.28)');
  gloss.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gloss;
  g.beginPath();
  g.ellipse(cx, cy - r * 0.48, r * 0.7, r * 0.4, 0, 0, TAU);
  g.fill();

  // Emblem.
  g.save();
  g.translate(cx, cy);
  if (down) g.rotate(Math.PI);
  g.shadowColor = `rgba(${col.rgb},1)`;
  g.shadowBlur = size * 0.14;
  g.strokeStyle = col.light;
  g.fillStyle = col.light;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = Math.max(1.5, size * 0.055);
  emblem(g, kind, r * 0.62);
  g.restore();
  return cv;
}

function arrow(g: CanvasRenderingContext2D, ang: number, r0: number, r1: number, head: number): void {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  g.beginPath();
  g.moveTo(c * r0, s * r0);
  g.lineTo(c * r1, s * r1);
  g.moveTo(c * r1 - Math.cos(ang - 0.6) * head, s * r1 - Math.sin(ang - 0.6) * head);
  g.lineTo(c * r1, s * r1);
  g.lineTo(c * r1 - Math.cos(ang + 0.6) * head, s * r1 - Math.sin(ang + 0.6) * head);
  g.stroke();
}

function dot(g: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.fill();
}

function emblem(g: CanvasRenderingContext2D, kind: Kind, u: number): void {
  switch (kind) {
    case CORE: {
      g.beginPath();
      g.moveTo(0, -u * 1.02);
      g.lineTo(u * 0.74, 0);
      g.lineTo(0, u * 1.02);
      g.lineTo(-u * 0.74, 0);
      g.closePath();
      g.stroke();
      g.beginPath();
      g.moveTo(0, -u * 0.48);
      g.lineTo(u * 0.34, 0);
      g.lineTo(0, u * 0.48);
      g.lineTo(-u * 0.34, 0);
      g.closePath();
      g.fill();
      break;
    }
    case LANCER:
      for (let k = 0; k < 4; k++) arrow(g, (k * Math.PI) / 2, u * 0.22, u * 0.98, u * 0.34);
      dot(g, 0, 0, u * 0.11);
      break;
    case ARC:
      for (let k = 0; k < 4; k++) arrow(g, Math.PI / 4 + (k * Math.PI) / 2, u * 0.22, u * 0.98, u * 0.34);
      dot(g, 0, 0, u * 0.11);
      break;
    case NOVA: {
      g.beginPath();
      for (let k = 0; k < 16; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 8;
        const rr = k % 2 === 0 ? (k % 4 === 0 ? u * 1.05 : u * 0.78) : u * 0.3;
        const x = Math.cos(a) * rr;
        const y = Math.sin(a) * rr;
        if (k === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.closePath();
      g.globalAlpha = 0.9;
      g.fill();
      g.globalAlpha = 1;
      break;
    }
    case LEAPER: {
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        dot(g, Math.cos(a) * u * 0.92, Math.sin(a) * u * 0.92, u * 0.135);
      }
      g.beginPath();
      g.moveTo(0, -u * 0.36);
      g.lineTo(u * 0.36, 0);
      g.lineTo(0, u * 0.36);
      g.lineTo(-u * 0.36, 0);
      g.closePath();
      g.fill();
      break;
    }
    case SPARK: {
      g.beginPath();
      g.moveTo(-u * 0.66, u * 0.22);
      g.lineTo(0, -u * 0.5);
      g.lineTo(u * 0.66, u * 0.22);
      g.stroke();
      dot(g, 0, u * 0.48, u * 0.14);
      break;
    }
  }
}

/** Soft additive glow dot used by particles and highlights. */
const glowCache = new Map<string, HTMLCanvasElement>();
export function glow(rgb: string, size = 64): HTMLCanvasElement {
  const key = `${rgb}|${size}`;
  let c = glowCache.get(key);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, `rgba(${rgb},1)`);
    grad.addColorStop(0.25, `rgba(${rgb},0.55)`);
    grad.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    glowCache.set(key, c);
  }
  return c;
}

/** Small PNG data URLs for HUD icons (captured pieces, rules sheet). */
const iconCache = new Map<string, string>();
export function iconURL(kind: Kind, side: Side, px = 44): string {
  const key = `${kind}|${side}|${px}`;
  let u = iconCache.get(key);
  if (!u) {
    const src = drawToken(kind, side, px, false);
    u = src.toDataURL('image/png');
    iconCache.set(key, u);
  }
  return u;
}
