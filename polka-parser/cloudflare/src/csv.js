// CSV как в polka/exporters.py: UTF-8 BOM, CRLF, QUOTE_MINIMAL, те же заголовки.
import { CSV_HEADERS } from './config.js';

/** Экранировать поле по правилам Python csv.writer (QUOTE_MINIMAL). */
export function csvEscape(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function csvRow(values) {
  return values.map(csvEscape).join(',');
}

/** Строка книги в порядке CSV_HEADERS; null/undefined → пустое поле. */
export function csvBookRow(book) {
  const hasPrice = book.price !== null && book.price !== undefined;
  return [
    book.title ?? '',
    hasPrice ? Number(book.price).toFixed(2) : '',
    book.rating === null || book.rating === undefined ? '' : book.rating,
    book.availability || '',
    book.category ?? '',
    book.url ?? '',
    book.image_url || '',
  ];
}

/**
 * Собрать CSV (возвращает байты UTF-8 с BOM, как build_csv в Python).
 * @returns {Uint8Array}
 */
export function buildCsv(books) {
  const lines = [csvRow(CSV_HEADERS)];
  for (const book of books) lines.push(csvRow(csvBookRow(book)));
  const text = `\uFEFF${lines.join('\r\n')}\r\n`;
  return new TextEncoder().encode(text);
}

/** Текст CSV без BOM — удобно для проверок и отладки. */
export function buildCsvText(books) {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(buildCsv(books));
}
