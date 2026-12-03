/** Tiny persisted settings. Storage can throw (private mode), so every access is guarded. */
import type { Level } from '../shared/ai.ts';

export interface Settings {
  sound: boolean;
  haptics: boolean;
  hints: boolean;
  level: Level;
  name: string;
  seenRules: boolean;
}

const KEY = 'gambit-bid:v1';
const defaults: Settings = { sound: true, haptics: true, hints: true, level: 'normal', name: '', seenRules: false };

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    /* ignore */
  }
  return { ...defaults };
}

export const settings: Settings = load();

export function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* ignore */
  }
}

export function session(key: string, value?: string | null): string | null {
  try {
    if (value === undefined) return sessionStorage.getItem(key);
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
  return null;
}
