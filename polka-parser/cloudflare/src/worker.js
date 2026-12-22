// HTTP-слой Cloudflare Worker: маршруты, TTL-кэш, ошибки, security-заголовки.
import { catalogCacheKey, createCache } from './cache.js';
import {
  CATEGORY_LIST,
  CACHE_MAX_ENTRIES,
  CACHE_TTL_MS,
  CSV_MEDIA_TYPE,
  DEMO_MAX_PAGES,
  MAX_ATTEMPTS,
  BACKOFF_MS,
  PAGE_DELAY_MS,
  SITE,
  TIMEOUT_MS,
  XLSX_MEDIA_TYPE,
} from './config.js';
import { buildCsv } from './csv.js';
import { resultToDict } from './models.js';
import { collectBooks, ScrapeError } from './scraper.js';
import { parseExportQuery, REQUEST_HINT_MESSAGE, ValidationError, validateCatalogRequest } from './validation.js';
import { buildXlsx } from './xlsx.js';

// Дословно как middleware в polka/demo.py.
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; img-src 'self' https://books.toscrape.com data:; " +
  "style-src 'self'; script-src 'self'; connect-src 'self'; " +
  "font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
});

export class ApiError extends Error {
  constructor(status, code, message, headers = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function jsonResponse(status, payload, extraHeaders = null) {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Для HEAD отдаём те же статус и заголовки, что для GET, но без тела. */
function forMethod(method, response) {
  if (method !== 'HEAD') return response;
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function assertMethod(method, allowed) {
  if (!allowed.includes(method)) {
    throw new ApiError(
      405,
      'method_not_allowed',
      'Метод не поддерживается для этого маршрута.',
      { Allow: allowed.join(', ') },
    );
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Создать обработчик Worker с инъекцией зависимостей (для тестов).
 * options: fetchImpl, sleep, now, cache, ttlMs, maxEntries, pageDelayMs,
 *          backoffMs, attempts, timeoutMs, collect.
 */
export function createWorker(options = {}) {
  const fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS;
  const cache = options.cache ?? createCache({ ttlMs, now, maxEntries: options.maxEntries ?? CACHE_MAX_ENTRIES });
  const pageDelayMs = options.pageDelayMs ?? PAGE_DELAY_MS;
  const backoffMs = options.backoffMs ?? BACKOFF_MS;
  const attempts = options.attempts ?? MAX_ATTEMPTS;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const collect = options.collect ?? collectBooks;

  async function getCatalog(params) {
    const key = catalogCacheKey(params);
    const cachedResult = cache.get(key);
    if (cachedResult !== undefined) return { result: cachedResult, cached: true };
    let result;
    try {
      result = await collect(params, {
        fetchImpl,
        sleep,
        now,
        pageDelayMs,
        backoffMs,
        attempts,
        timeoutMs,
      });
    } catch (error) {
      if (error instanceof ScrapeError) {
        throw new ApiError(502, 'source_unavailable', error.message);
      }
      throw error;
    }
    cache.set(key, result);
    return { result, cached: false };
  }

  async function readCatalogPayload(request) {
    let text;
    try {
      text = await request.text();
    } catch {
      throw new ValidationError(REQUEST_HINT_MESSAGE);
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ValidationError(REQUEST_HINT_MESSAGE);
    }
    return validateCatalogRequest(payload);
  }

  async function serveAsset(assetPath, method, env, requestUrl) {
    if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
      throw new Error('ASSETS binding is not configured');
    }
    const assetRequest = new Request(new URL(assetPath, requestUrl.origin).href, {
      method: method === 'HEAD' ? 'HEAD' : 'GET',
    });
    const assetResponse = await env.ASSETS.fetch(assetRequest);
    if (assetResponse.status === 404) {
      throw new ApiError(404, 'not_found', 'Страница не найдена.');
    }
    if (assetResponse.status === 304) return assetResponse;
    if (!assetResponse.ok) {
      throw new Error(`ASSETS returned HTTP ${assetResponse.status}`);
    }
    return assetResponse;
  }

  async function route(request, env) {
    const url = new URL(request.url);
    const method = String(request.method || 'GET').toUpperCase();
    const path = url.pathname;

    // --- Статические страницы и файлы ---
    let assetPath = null;
    if (path === '/') assetPath = '/index.html';
    else if (path === '/legal/privacy') assetPath = '/legal/privacy.html';
    else if (path === '/legal/offer') assetPath = '/legal/offer.html';
    else if (path === '/api/docs') assetPath = '/docs.html';
    else if (path.startsWith('/static/')) assetPath = path;

    if (assetPath !== null) {
      assertMethod(method, ['GET', 'HEAD']);
      const response = await serveAsset(assetPath, method, env, url);
      return forMethod(method, response);
    }

    // --- JSON API ---
    if (path === '/health') {
      assertMethod(method, ['GET', 'HEAD']);
      return forMethod(method, jsonResponse(200, { status: 'ok', service: 'polka' }));
    }

    if (path === '/api/categories') {
      assertMethod(method, ['GET', 'HEAD']);
      const body = {
        categories: CATEGORY_LIST.map((category) => ({ slug: category.slug, title: category.title })),
        max_pages: DEMO_MAX_PAGES,
        source: SITE,
      };
      return forMethod(method, jsonResponse(200, body));
    }

    if (path === '/api/books') {
      assertMethod(method, ['POST']);
      const params = await readCatalogPayload(request);
      const { result, cached } = await getCatalog(params);
      return jsonResponse(200, resultToDict(result, cached));
    }

    if (path === '/api/export.xlsx' || path === '/api/export.csv') {
      assertMethod(method, ['GET', 'HEAD']);
      const params = parseExportQuery(url.searchParams);
      const { result } = await getCatalog(params);
      const isXlsx = path.endsWith('.xlsx');
      const body = isXlsx ? buildXlsx(result) : buildCsv(result.books);
      const response = new Response(body, {
        status: 200,
        headers: {
          'Content-Type': isXlsx ? XLSX_MEDIA_TYPE : CSV_MEDIA_TYPE,
          'Content-Disposition': `attachment; filename="polka-${params.category}.${isXlsx ? 'xlsx' : 'csv'}"`,
          'Cache-Control': 'no-store',
        },
      });
      return forMethod(method, response);
    }

    throw new ApiError(404, 'not_found', 'Страница не найдена.');
  }

  async function handle(request, env) {
    try {
      return withSecurityHeaders(await route(request, env));
    } catch (error) {
      if (error instanceof ValidationError) {
        return withSecurityHeaders(
          jsonResponse(422, { error: { code: 'validation_error', message: error.message } }),
        );
      }
      if (error instanceof ApiError) {
        return withSecurityHeaders(
          jsonResponse(error.status, { error: { code: error.code, message: error.message } }, error.headers),
        );
      }
      // Неожиданная ошибка: наружу — только безопасный текст, без стека и деталей.
      console.error(
        'polka: internal error:',
        error && error.name ? error.name : 'Error',
        error && error.message ? error.message : '',
      );
      return withSecurityHeaders(
        jsonResponse(500, {
          error: { code: 'internal_error', message: 'Внутренняя ошибка демо. Повторите запрос.' },
        }),
      );
    }
  }

  return {
    fetch(request, env) {
      return handle(request, env);
    },
  };
}
