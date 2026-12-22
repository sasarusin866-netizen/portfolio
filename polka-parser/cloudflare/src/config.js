// Константы порта «Полки» (зеркало polka/models.py и polka/scraper.py).

export const SOURCE = 'https://books.toscrape.com/';
export const SITE = 'books.toscrape.com';
export const CATEGORY_PATH_PREFIX = '/catalogue/category/books/';

// Как в Python: один запрос к странице каталога, без массового обхода.
export const USER_AGENT =
  'PolkaCatalogDemo/1.0 (educational portfolio parser; ' +
  'single requests, no bulk crawling; +https://books.toscrape.com/)';

export const TIMEOUT_MS = 15000;
export const MAX_ATTEMPTS = 3;
export const BACKOFF_MS = 800;
export const PAGE_DELAY_MS = 300;
export const CACHE_TTL_MS = 300000;
export const CACHE_MAX_ENTRIES = 128;
export const DEMO_MAX_PAGES = 5;

// Только проверенные категории с главной страницы сайта.
const CATEGORY_ROWS = [
  ['travel', 'travel_2', 'Путешествия'],
  ['mystery', 'mystery_3', 'Детективы'],
  ['historical-fiction', 'historical-fiction_4', 'Историческая проза'],
  ['classics', 'classics_6', 'Классика'],
  ['philosophy', 'philosophy_7', 'Философия'],
  ['romance', 'romance_8', 'Романы о любви'],
  ['fiction', 'fiction_10', 'Художественная литература'],
  ['poetry', 'poetry_23', 'Поэзия'],
  ['science', 'science_22', 'Наука'],
  ['young-adult', 'young-adult_21', 'Подростковая литература'],
];

export const CATEGORY_LIST = Object.freeze(
  CATEGORY_ROWS.map(([slug, path, title]) => Object.freeze({ slug, path, title })),
);
export const CATEGORIES = Object.freeze(
  Object.fromEntries(CATEGORY_LIST.map((category) => [category.slug, category])),
);

export const BOOKS_SHEET = 'Книги';
export const SUMMARY_SHEET = 'Сводка';
export const BOOKS_HEADERS = Object.freeze([
  'Название',
  'Цена, GBP',
  'Рейтинг',
  'Наличие',
  'Категория',
  'Ссылка на товар',
  'Ссылка на обложку',
]);
export const CSV_HEADERS = BOOKS_HEADERS;
export const PRICE_FORMAT = '£#,##0.00';
export const HEADER_FILL = 'E6DBC6';
export const HEADER_FONT_COLOR = '1F2723';
export const HYPERLINK_FONT_COLOR = '0563C1';
export const BOOKS_WIDTHS = Object.freeze([46, 13, 10, 16, 28, 62, 62]);
export const SUMMARY_WIDTHS = Object.freeze([28, 86]);

export const XLSX_MEDIA_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const CSV_MEDIA_TYPE = 'text/csv; charset=utf-8';
