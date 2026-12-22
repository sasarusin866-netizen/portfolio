// Сериализация книги и результата сбора в формат Python-демо.
import { SOURCE } from './config.js';

export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/** Book → элемент массива books в ответе API. */
export function bookToDict(book) {
  return {
    title: book.title,
    price: book.price === null || book.price === undefined ? null : Number(book.price),
    currency: 'GBP',
    rating: book.rating === null || book.rating === undefined ? null : book.rating,
    availability: book.availability === null || book.availability === undefined ? null : book.availability,
    url: book.url,
    image_url: book.image_url === null || book.image_url === undefined ? null : book.image_url,
    category: book.category,
  };
}

/** CatalogResult → {books, summary} с флагом cached (в Python его добавляет demo.py). */
export function resultToDict(result, cached = false) {
  return {
    books: result.books.map(bookToDict),
    summary: {
      category: result.category,
      category_title: result.category_title,
      pages: result.pages,
      pages_fetched: result.pages_fetched,
      max_price: result.max_price === null || result.max_price === undefined ? null : result.max_price,
      min_rating: result.min_rating,
      found: result.found,
      filtered: result.filtered,
      returned: result.books.length,
      elapsed_seconds: round2(result.elapsed_seconds),
      collected_at: result.collected_at,
      source: result.source || SOURCE,
      cached: Boolean(cached),
    },
  };
}
