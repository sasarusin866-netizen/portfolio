import { describe, expect, it } from 'vitest';
import {
  SAVE_KEYS,
  formatClock,
  formatSeconds,
  getLocalStorage,
  readBest,
  readLevelBest,
  readMuted,
  writeBest,
  writeLevelBest,
  writeMuted,
} from '../src/game';
import type { KeyValueStore } from '../src/game';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

const brokenStore: KeyValueStore = {
  getItem: () => {
    throw new Error('storage disabled');
  },
  setItem: () => {
    throw new Error('quota');
  },
};

describe('Сохранения и форматирование', () => {
  it('ключи версионированы', () => {
    expect(SAVE_KEYS.best).toBe('pismo.v1.best');
    expect(SAVE_KEYS.mute).toBe('pismo.v1.mute');
  });

  it('лучшее время читается и пишется под версионированным ключом', () => {
    const store = memoryStore();
    expect(readBest(store)).toBeNull();
    expect(writeBest(store, 42.637)).toBe(true);
    expect(store.data[SAVE_KEYS.best]).toBe('42.64');
    expect(readBest(store)).toBeCloseTo(42.64, 5);
  });

  it('у каждого района свой рекорд, а первый совместим со старым ключом', () => {
    const store = memoryStore({ [SAVE_KEYS.best]: '44.5' });
    expect(readLevelBest(store, 'sloboda')).toBe(44.5);
    expect(writeLevelBest(store, 'sloboda', 41.236)).toBe(true);
    expect(store.data[SAVE_KEYS.best]).toBe('41.24');
    expect(writeLevelBest(store, 'kryshi', 80.444)).toBe(true);
    expect(writeLevelBest(store, 'vorchuny', 67.555)).toBe(true);
    expect(store.data['pismo.v2.best.kryshi']).toBe('80.44');
    expect(store.data['pismo.v2.best.vorchuny']).toBe('67.56');
    expect(readLevelBest(store, 'kryshi')).toBe(80.44);
    expect(readLevelBest(store, 'vorchuny')).toBe(67.56);
    expect(readBest(store)).toBe(41.24);
    // Один район не перетирает и не подхватывает рекорд другого.
    expect(readLevelBest(memoryStore({ 'pismo.v2.best.kryshi': '72' }), 'sloboda')).toBeNull();
    expect(readLevelBest(store, 'unknown')).toBeNull();
    expect(writeLevelBest(null, 'kryshi', 20)).toBe(false);
  });

  it('битые или нереальные значения считаются отсутствием рекорда', () => {
    expect(readBest(memoryStore({ [SAVE_KEYS.best]: 'abc' }))).toBeNull();
    expect(readBest(memoryStore({ [SAVE_KEYS.best]: '-3' }))).toBeNull();
    expect(readBest(memoryStore({ [SAVE_KEYS.best]: '0' }))).toBeNull();
    expect(readBest(memoryStore({ [SAVE_KEYS.best]: 'Infinity' }))).toBeNull();
    expect(readBest(memoryStore({ [SAVE_KEYS.best]: '999999' }))).toBeNull();
    expect(writeBest(memoryStore(), Number.NaN)).toBe(false);
    expect(writeBest(null, 10)).toBe(false);
  });

  it('mute по умолчанию выключен и переживает перезагрузку', () => {
    const store = memoryStore();
    expect(readMuted(store)).toBe(false);
    expect(writeMuted(store, true)).toBe(true);
    expect(store.data[SAVE_KEYS.mute]).toBe('1');
    expect(readMuted(store)).toBe(true);
    writeMuted(store, false);
    expect(readMuted(store)).toBe(false);
  });

  it('недоступное хранилище не роняет игру', () => {
    expect(readBest(brokenStore)).toBeNull();
    expect(writeBest(brokenStore, 30)).toBe(false);
    expect(readMuted(brokenStore)).toBe(false);
    expect(writeMuted(brokenStore, true)).toBe(false);
    expect(readBest(null)).toBeNull();
    expect(readMuted(undefined)).toBe(false);
  });

  it('getLocalStorage безопасно достаёт хранилище или возвращает null', () => {
    const store = memoryStore();
    expect(getLocalStorage({ localStorage: store })).toBe(store);
    expect(getLocalStorage(null)).toBeNull();
    const hostile = {
      get localStorage(): KeyValueStore {
        throw new Error('SecurityError');
      },
    };
    expect(getLocalStorage(hostile)).toBeNull();
  });

  it('форматирование часов и секунд', () => {
    expect(formatClock(90)).toBe('1:30');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(59.2)).toBe('1:00');
    expect(formatClock(-5)).toBe('0:00');
    expect(formatClock(45)).toBe('0:45');
    expect(formatSeconds(42.64)).toBe('42.6 с');
    expect(formatSeconds(7)).toBe('7.0 с');
  });
});
