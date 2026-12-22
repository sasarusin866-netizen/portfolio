// Фильтры по цене и рейтингу — та же семантика, что в polka/filters.py:
// null-цена отсеивается при заданном max_price, null-рейтинг считается нулём.

const POWERS_OF_TEN = new Map();

function powerOfTen(exponent) {
  let value = POWERS_OF_TEN.get(exponent);
  if (value === undefined) {
    value = 10n ** BigInt(exponent);
    POWERS_OF_TEN.set(exponent, value);
  }
  return value;
}

/** Разложить конечное число в {digits: BigInt, exponent} по его десятичной записи. */
function decimalParts(value) {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(value).trim().toLowerCase());
  if (!match) return null;
  const fraction = match[3] || '';
  let digits = BigInt(match[2] + fraction);
  if (match[1] === '-') digits = -digits;
  const exponent = (match[4] ? Number.parseInt(match[4], 10) : 0) - fraction.length;
  return { digits, exponent };
}

/**
 * Сравнение без float-ошибок: price (в центах) > maxPrice?
 * Эквивалент `book.price > Decimal(str(max_price))` из Python.
 */
export function priceExceedsLimit(price, maxPrice) {
  const cents = BigInt(Math.round(Number(price) * 100));
  const limit = decimalParts(maxPrice);
  if (limit === null) return true; // некорректный лимит трактуем консервативно
  const shift = limit.exponent + 2;
  if (shift >= 0) return cents * powerOfTen(shift) > limit.digits;
  return cents > limit.digits * powerOfTen(-shift);
}

/**
 * Вернуть [подходящие книги, число отсеянных].
 * @param {Array} books
 * @param {number|null} maxPrice
 * @param {number} minRating
 */
export function applyFilters(books, maxPrice = null, minRating = 0) {
  const kept = [];
  let dropped = 0;
  const hasLimit = maxPrice !== null && maxPrice !== undefined;
  for (const book of books) {
    if (hasLimit) {
      if (
        book.price === null ||
        book.price === undefined ||
        priceExceedsLimit(book.price, maxPrice)
      ) {
        dropped += 1;
        continue;
      }
    }
    if ((book.rating || 0) < minRating) {
      dropped += 1;
      continue;
    }
    kept.push(book);
  }
  return [kept, dropped];
}
