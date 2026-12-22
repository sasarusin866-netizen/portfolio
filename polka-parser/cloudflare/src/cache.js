// TTL-кэш результатов сбора в памяти изолята. Без диска и без внешних хранилищ.
import { CACHE_MAX_ENTRIES, CACHE_TTL_MS } from './config.js';

/**
 * @param {{ttlMs?: number, now?: () => number, maxEntries?: number}} options
 */
export function createCache({
  ttlMs = CACHE_TTL_MS,
  now = () => Date.now(),
  maxEntries = CACHE_MAX_ENTRIES,
} = {}) {
  const items = new Map(); // key → {expiresAt, value}; порядок Map = порядок вставки

  function pruneExpired() {
    const current = now();
    for (const [key, item] of items) {
      if (current >= item.expiresAt) items.delete(key);
    }
  }

  return {
    get(key) {
      const item = items.get(key);
      if (item === undefined) return undefined;
      if (now() >= item.expiresAt) {
        items.delete(key);
        return undefined;
      }
      return item.value;
    },
    set(key, value) {
      if (ttlMs <= 0) return;
      items.delete(key);
      items.set(key, { expiresAt: now() + ttlMs, value });
      if (items.size > maxEntries) {
        pruneExpired();
        while (items.size > maxEntries) {
          const oldestKey = items.keys().next().value;
          items.delete(oldestKey);
        }
      }
    },
    delete(key) {
      return items.delete(key);
    },
    clear() {
      items.clear();
    },
    get size() {
      return items.size;
    },
  };
}

/** Ключ кэша по нормализованным параметрам (40 и 40.0 — одно и то же). */
export function catalogCacheKey(params) {
  return JSON.stringify([
    params.category,
    params.pages,
    params.max_price === undefined ? null : params.max_price,
    params.min_rating,
  ]);
}
