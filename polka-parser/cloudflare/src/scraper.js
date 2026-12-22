// Сбор каталога books.toscrape.com: разбор HTML, ретраи, пагинация, дедупликация.
import {
  BACKOFF_MS,
  CATEGORIES,
  CATEGORY_PATH_PREFIX,
  DEMO_MAX_PAGES,
  MAX_ATTEMPTS,
  PAGE_DELAY_MS,
  SITE,
  SOURCE,
  TIMEOUT_MS,
  USER_AGENT,
} from './config.js';
import { applyFilters } from './filters.js';
import { findElements, hasClass, resolveUrl, textOf } from './html.js';

const RATING_WORDS = Object.freeze({ One: 1, Two: 2, Three: 3, Four: 4, Five: 5 });
const UNTITLED_BOOK = 'Название не указано';

export class ScrapeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScrapeError';
  }
}

/**
 * Округлить неотрицательную десятичную строку до центов банковским способом
 * (ROUND_HALF_EVEN, как Decimal.quantize в Python).
 */
function roundToCents(raw) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) return null;
  const fraction = match[2] || '';
  const digits = BigInt(match[1] + fraction);
  const shift = 2 - fraction.length; // насколько сдвинуть десятичную точку до центов
  let cents;
  if (shift >= 0) {
    cents = digits * 10n ** BigInt(shift);
  } else {
    const divisor = 10n ** BigInt(-shift);
    const quotient = digits / divisor;
    const remainder = digits % divisor;
    const twiceRemainder = remainder * 2n;
    cents =
      twiceRemainder > divisor || (twiceRemainder === divisor && quotient % 2n === 1n)
        ? quotient + 1n
        : quotient;
  }
  return Number(cents) / 100;
}

/** «£1,234.56» → 1234.56; нет цифр/undefined → null. */
export function parsePrice(text) {
  if (text === null || text === undefined || text === '') return null;
  const match = /\d[\d,]*(?:\.\d+)?/.exec(String(text));
  if (!match) return null;
  const value = roundToCents(match[0].replace(/,/g, ''));
  if (value === null || !Number.isFinite(value)) return null;
  return value;
}

/** Класс star-rating: One..Five → 1..5; неизвестное слово/нет класса → null. */
export function parseRating(attrs) {
  if (!attrs || typeof attrs !== 'object') return null;
  const classes = String(attrs.class || '').split(/\s+/);
  for (const name of classes) {
    if (Object.prototype.hasOwnProperty.call(RATING_WORDS, name)) return RATING_WORDS[name];
  }
  return null;
}

/**
 * Разобрать карточку <article class="product_pod">.
 * Без ссылки на товар возвращает null.
 * @param {{attrs: object, inner: string}} article
 */
export function parseBookCard(article, pageUrl, categoryTitle) {
  if (!article || typeof article.inner !== 'string') return null;
  const heading = findElements(article.inner, 'h3')[0];
  const link = heading
    ? findElements(heading.inner, 'a').find((anchor) => Object.prototype.hasOwnProperty.call(anchor.attrs, 'href'))
    : null;
  const url = resolveUrl(pageUrl, link ? link.attrs.href : null);
  if (url === null) return null;

  let title = '';
  if (link) {
    title = String(link.attrs.title || textOf(link.inner) || '').trim();
  }
  if (!title) title = UNTITLED_BOOK;

  const image = findElements(article.inner, 'img')[0];
  const imageUrl = resolveUrl(pageUrl, image ? image.attrs.src : null);

  const paragraphs = findElements(article.inner, 'p');
  const priceTag = paragraphs.find((paragraph) => hasClass(paragraph.attrs, 'price_color'));
  const ratingTag = paragraphs.find((paragraph) => hasClass(paragraph.attrs, 'star-rating'));
  const stockTag = paragraphs.find(
    (paragraph) => hasClass(paragraph.attrs, 'instock') && hasClass(paragraph.attrs, 'availability'),
  );

  return {
    title,
    price: parsePrice(priceTag ? textOf(priceTag.inner) : null),
    rating: parseRating(ratingTag ? ratingTag.attrs : null),
    availability: stockTag ? textOf(stockTag.inner) : null,
    url,
    image_url: imageUrl,
    category: categoryTitle,
  };
}

/**
 * Разобрать страницу каталога.
 * @returns {{books: Array, nextUrl: string|null}}
 */
export function parseCatalogPage(html, pageUrl, categoryTitle) {
  const books = [];
  for (const article of findElements(html, 'article')) {
    if (!hasClass(article.attrs, 'product_pod')) continue;
    const book = parseBookCard(article, pageUrl, categoryTitle);
    if (book !== null) books.push(book);
  }

  let nextUrl = null;
  for (const item of findElements(html, 'li')) {
    if (!hasClass(item.attrs, 'next')) continue;
    const anchor = findElements(item.inner, 'a').find((element) =>
      Object.prototype.hasOwnProperty.call(element.attrs, 'href'),
    );
    if (anchor) {
      nextUrl = resolveUrl(pageUrl, anchor.attrs.href);
      break;
    }
  }
  return { books, nextUrl };
}

/** URL первой страницы категории. */
export function categoryUrl(category) {
  return new URL(`catalogue/category/books/${category.path}/index.html`, SOURCE).href;
}

/**
 * Защита от ухода со страниц выбранной категории: только https,
 * books.toscrape.com и путь /catalogue/category/books/<path>/.
 */
export function isCategoryPageUrl(url, category) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== SITE ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return false;
  }
  return parsed.pathname.startsWith(`${CATEGORY_PATH_PREFIX}${category.path}/`);
}

export const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isTimeoutError(error) {
  const name = error && typeof error === 'object' ? error.name : '';
  return name === 'TimeoutError' || name === 'AbortError';
}

function problemFromError(error) {
  if (isTimeoutError(error)) return 'TimeoutError';
  const name = error && typeof error === 'object' ? error.name : '';
  return typeof name === 'string' && name.length > 0 ? name : 'Error';
}

/**
 * GET страницы каталога: timeout 15 с, до 3 попыток, пауза 0.8 с × 2^n.
 * 4xx (кроме 429) не повторяются. Наружу отдаётся только безопасное описание.
 */
export async function fetchCatalogPage(
  url,
  {
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    attempts = MAX_ATTEMPTS,
    timeoutMs = TIMEOUT_MS,
    backoffMs = BACKOFF_MS,
    userAgent = USER_AGENT,
  } = {},
) {
  let lastProblem = 'неизвестная ошибка';
  if (typeof fetchImpl !== 'function') {
    throw new ScrapeError(
      'Не удалось получить страницу каталога (TypeError). Повторите запрос позже.',
    );
  }
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response = null;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'User-Agent': userAgent,
          Accept: 'text/html,application/xhtml+xml',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastProblem = problemFromError(error);
      response = null;
    }

    if (response) {
      if (response.status < 400) {
        let html = null;
        try {
          html = await response.text();
        } catch (error) {
          lastProblem = problemFromError(error);
        }
        if (html !== null) return html;
      } else {
        lastProblem = `HTTP ${response.status}`;
        try {
          if (response.body) await response.body.cancel();
        } catch {
          // тело уже прочитано или отменено — не важно
        }
        if (response.status !== 429 && response.status < 500) break;
      }
    }

    if (attempt < attempts - 1) await sleep(backoffMs * 2 ** attempt);
  }
  throw new ScrapeError(
    `Не удалось получить страницу каталога (${lastProblem}). Повторите запрос позже.`,
  );
}

/**
 * Собрать каталог выбранной категории (не более DEMO_MAX_PAGES страниц).
 * @param {{category: string, pages: number, max_price: number|null, min_rating: number}} params
 * @param {object} deps — инъекция fetchImpl/sleep/now/... для тестов.
 */
export async function collectBooks(params, deps = {}) {
  const { category: slug, pages, max_price: maxPrice = null, min_rating: minRating = 0 } = params || {};
  const category = Object.prototype.hasOwnProperty.call(CATEGORIES, slug) ? CATEGORIES[slug] : null;
  if (!category) throw new Error('Неизвестная категория');
  if (!Number.isInteger(pages) || pages < 1) throw new Error('Нужна хотя бы одна страница');

  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const sleep = typeof deps.sleep === 'function' ? deps.sleep : defaultSleep;
  const pageDelayMs = deps.pageDelayMs ?? PAGE_DELAY_MS;
  const fetchOptions = {
    fetchImpl: deps.fetchImpl ?? globalThis.fetch,
    sleep,
    attempts: deps.attempts ?? MAX_ATTEMPTS,
    timeoutMs: deps.timeoutMs ?? TIMEOUT_MS,
    backoffMs: deps.backoffMs ?? BACKOFF_MS,
    userAgent: deps.userAgent ?? USER_AGENT,
  };

  const startedMs = now();
  const collectedAt = new Date(startedMs).toISOString().replace(/\.\d{3}Z$/, '+00:00');

  // Жёсткий предел демо: даже прямой вызов не сходит больше чем на 5 страниц.
  const pageLimit = Math.min(pages, DEMO_MAX_PAGES);
  let currentUrl = categoryUrl(category);
  const unique = new Map();
  let pagesFetched = 0;

  for (let pageNumber = 0; pageNumber < pageLimit; pageNumber += 1) {
    if (currentUrl === null) break;
    const html = await fetchCatalogPage(currentUrl, fetchOptions);
    const { books, nextUrl } = parseCatalogPage(html, currentUrl, category.title);
    pagesFetched += 1;
    for (const book of books) {
      if (!unique.has(book.url)) unique.set(book.url, book);
    }
    // Следующая страница — только внутри выбранной категории на том же сайте.
    currentUrl = nextUrl !== null && isCategoryPageUrl(nextUrl, category) ? nextUrl : null;
    if (pageNumber + 1 < pageLimit && currentUrl !== null) await sleep(pageDelayMs);
  }

  const allBooks = [...unique.values()];
  const [kept, dropped] = applyFilters(allBooks, maxPrice, minRating);
  const elapsedSeconds = Math.round(((now() - startedMs) / 1000) * 100) / 100;

  return {
    books: kept,
    category: category.slug,
    category_title: category.title,
    pages,
    pages_fetched: pagesFetched,
    max_price: maxPrice,
    min_rating: minRating,
    found: allBooks.length,
    filtered: dropped,
    elapsed_seconds: elapsedSeconds,
    collected_at: collectedAt,
    source: SOURCE,
  };
}
