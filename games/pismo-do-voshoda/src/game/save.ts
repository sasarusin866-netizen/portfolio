/**
 * Безопасная обёртка над localStorage. Ключи версионированы.
 * Модуль не трогает window напрямую: хранилище передаётся снаружи.
 */

export const SAVE_KEYS = {
  best: 'pismo.v1.best',
  mute: 'pismo.v1.mute',
  /** Префикс личных рекордов новых уровней кампании. */
  levelBestPrefix: 'pismo.v2.best.',
} as const;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Достаёт localStorage, не падая в приватном режиме и при запрете хранилища. */
export function getLocalStorage(host: { localStorage?: KeyValueStore } | null | undefined): KeyValueStore | null {
  try {
    return host?.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Лучшее время в секундах или null, если записи нет или она битая. */
export function readBest(store: KeyValueStore | null | undefined): number | null {
  if (!store) return null;
  try {
    const raw = store.getItem(SAVE_KEYS.best);
    if (raw === null) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0 || value > 3600) return null;
    return value;
  } catch {
    return null;
  }
}

/** Возвращает true, если запись удалась. */
export function writeBest(store: KeyValueStore | null | undefined, seconds: number): boolean {
  if (!store || !Number.isFinite(seconds) || seconds <= 0) return false;
  try {
    store.setItem(SAVE_KEYS.best, String(Math.round(seconds * 100) / 100));
    return true;
  } catch {
    return false;
  }
}

/** Рекорд конкретного района. Первый район читает старый ключ v1. */
export function levelBestKey(levelId: string): string {
  if (levelId === 'sloboda') return SAVE_KEYS.best;
  return `${SAVE_KEYS.levelBestPrefix}${levelId.replace(/[^a-z0-9-]/gi, '')}`;
}

export function readLevelBest(store: KeyValueStore | null | undefined, levelId: string): number | null {
  if (!store) return null;
  try {
    const raw = store.getItem(levelBestKey(levelId));
    if (raw === null) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0 || value > 3600) return null;
    return value;
  } catch {
    return null;
  }
}

export function writeLevelBest(store: KeyValueStore | null | undefined, levelId: string, seconds: number): boolean {
  if (!store || !Number.isFinite(seconds) || seconds <= 0) return false;
  try {
    store.setItem(levelBestKey(levelId), String(Math.round(seconds * 100) / 100));
    return true;
  } catch {
    return false;
  }
}

export function readMuted(store: KeyValueStore | null | undefined): boolean {
  if (!store) return false;
  try {
    return store.getItem(SAVE_KEYS.mute) === '1';
  } catch {
    return false;
  }
}

export function writeMuted(store: KeyValueStore | null | undefined, muted: boolean): boolean {
  if (!store) return false;
  try {
    store.setItem(SAVE_KEYS.mute, muted ? '1' : '0');
    return true;
  } catch {
    return false;
  }
}

/** Секунды → «42.6 с» для интерфейса. */
export function formatSeconds(seconds: number): string {
  return `${seconds.toFixed(1)} с`;
}

/** Секунды → «1:30» для таймера. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}
