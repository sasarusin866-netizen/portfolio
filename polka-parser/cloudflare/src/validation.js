// Валидация входных данных — зеркало polka/validation.py и polka/demo.py.
import { CATEGORIES, DEMO_MAX_PAGES } from './config.js';

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** Сообщение FastAPI-обработчика RequestValidationError (demo.py). */
export const REQUEST_HINT_MESSAGE =
  'Проверьте поля запроса. Страницы: целое число от 1 до 5. ' +
  'Рейтинг: целое число от 0 до 5. Цена: число не меньше 0. ' +
  'Категория должна быть из списка.';

/**
 * Проверить параметры сбора. Возвращает нормализованный набор:
 * {category, pages, max_price, min_rating}. bool/NaN/строки не проходят.
 */
export function validateParams(
  category,
  pages,
  maxPrice = null,
  minRating = 0,
  { maxPages = DEMO_MAX_PAGES } = {},
) {
  if (typeof category !== 'string' || !Object.prototype.hasOwnProperty.call(CATEGORIES, category)) {
    throw new ValidationError('Неизвестная категория. Выберите её из списка.');
  }
  if (typeof pages !== 'number' || !Number.isInteger(pages)) {
    throw new ValidationError('Число страниц должно быть целым числом.');
  }
  if (pages < 1 || pages > maxPages) {
    throw new ValidationError(`Число страниц: от 1 до ${maxPages}.`);
  }
  if (typeof minRating !== 'number' || !Number.isInteger(minRating)) {
    throw new ValidationError('Минимальный рейтинг должен быть целым числом.');
  }
  if (minRating < 0 || minRating > 5) {
    throw new ValidationError('Минимальный рейтинг: от 0 до 5.');
  }
  let normalizedPrice = null;
  if (maxPrice !== null && maxPrice !== undefined) {
    if (typeof maxPrice !== 'number') {
      throw new ValidationError('Максимальная цена должна быть числом.');
    }
    if (!Number.isFinite(maxPrice) || maxPrice < 0) {
      throw new ValidationError('Максимальная цена: число не меньше 0.');
    }
    normalizedPrice = maxPrice;
  }
  return { category, pages, max_price: normalizedPrice, min_rating: minRating };
}

/** Проверить тело POST /api/books (уже разобранный JSON). */
export function validateCatalogRequest(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ValidationError(REQUEST_HINT_MESSAGE);
  }
  if (typeof payload.category !== 'string') {
    // Отсутствующее или нестроковое поле — ошибка структуры запроса, как у Pydantic.
    throw new ValidationError(REQUEST_HINT_MESSAGE);
  }
  const pages = payload.pages === undefined ? 5 : payload.pages;
  const maxPrice = payload.max_price === undefined ? null : payload.max_price;
  const minRating = payload.min_rating === undefined ? 0 : payload.min_rating;
  return validateParams(payload.category, pages, maxPrice, minRating);
}

const INTEGER_PATTERN = /^[+-]?\d+$/;
const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Проверить query-параметры GET /api/export.xlsx и /api/export.csv. */
export function parseExportQuery(searchParams) {
  const rawCategory = searchParams.get('category');
  if (rawCategory === null) throw new ValidationError(REQUEST_HINT_MESSAGE);

  let pages = 5;
  const rawPages = searchParams.get('pages');
  if (rawPages !== null) {
    if (!INTEGER_PATTERN.test(rawPages)) {
      throw new ValidationError('Число страниц должно быть целым числом.');
    }
    pages = Number(rawPages);
  }

  let minRating = 0;
  const rawRating = searchParams.get('min_rating');
  if (rawRating !== null) {
    if (!INTEGER_PATTERN.test(rawRating)) {
      throw new ValidationError('Минимальный рейтинг должен быть целым числом.');
    }
    minRating = Number(rawRating);
  }

  let maxPrice = null;
  const rawPrice = searchParams.get('max_price');
  if (rawPrice !== null) {
    if (!NUMBER_PATTERN.test(rawPrice)) {
      throw new ValidationError('Максимальная цена должна быть числом.');
    }
    maxPrice = Number(rawPrice);
  }

  return validateParams(rawCategory, pages, maxPrice, minRating);
}
