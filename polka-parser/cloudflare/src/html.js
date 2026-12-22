// Мини-токенизатор HTML без DOM: учитывает кавычки в атрибутах, сущности,
// комментарии, void-теги, script/style и вложенность одинаковых тегов.
// Он не претендует на полноту HTML5 — только на надёжный разбор каталога.

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  pound: '£',
  euro: '€',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  laquo: '«',
  raquo: '»',
  times: '×',
  middot: '·',
  bull: '•',
  deg: '°',
  shy: '\u00ad',
  eacute: 'é',
  egrave: 'è',
  aacute: 'á',
  agrave: 'à',
  ouml: 'ö',
  uuml: 'ü',
  auml: 'ä',
  ccedil: 'ç',
  ntilde: 'ñ',
});

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

function codePointToString(codePoint) {
  if (
    !Number.isFinite(codePoint) ||
    codePoint <= 0 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return '\ufffd';
  }
  return String.fromCodePoint(codePoint);
}

/** Декодировать HTML-сущности (именованные из таблицы выше и числовые). */
export function decodeEntities(text) {
  if (text === null || text === undefined) return text;
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const codePoint = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return codePointToString(codePoint);
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

/** Разобрать строку атрибутов тега в объект (имена в нижнем регистре, первый дубль побеждает). */
export function parseAttributes(attributeText) {
  const attrs = Object.create(null);
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = pattern.exec(String(attributeText || ''))) !== null) {
    const name = match[1].toLowerCase();
    if (Object.prototype.hasOwnProperty.call(attrs, name)) continue;
    const rawValue = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeEntities(rawValue);
  }
  return attrs;
}

/**
 * Потоковый токенизатор: выдаёт открывающие и закрывающие теги.
 * Текст и содержимое script/style пропускаются.
 */
export function* tokenize(html) {
  const source = String(html ?? '');
  const length = source.length;
  let index = 0;
  while (index < length) {
    const lt = source.indexOf('<', index);
    if (lt < 0) break;
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      index = end < 0 ? length : end + 3;
      continue;
    }
    const next = source[lt + 1];
    if (next === '!' || next === '?') {
      const end = source.indexOf('>', lt + 2);
      index = end < 0 ? length : end + 1;
      continue;
    }
    const closing = next === '/';
    const nameStart = lt + (closing ? 2 : 1);
    const firstChar = source[nameStart] || '';
    if (!/[a-zA-Z]/.test(firstChar)) {
      index = lt + 1;
      continue;
    }
    let cursor = nameStart + 1;
    while (cursor < length && /[a-zA-Z0-9:-]/.test(source[cursor])) cursor += 1;
    const name = source.slice(nameStart, cursor).toLowerCase();

    // Ищем закрывающую '>' вне кавычек значения атрибута.
    let quote = null;
    let end = cursor;
    for (; end < length; end += 1) {
      const char = source[end];
      if (quote !== null) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
    }
    if (end >= length) break; // незакрытый тег — игнорируем хвост
    const rawAttributes = source.slice(cursor, end);
    const start = lt;
    const tagEnd = end + 1;

    if (closing) {
      yield { closing: true, name, start, end: tagEnd };
      index = tagEnd;
      continue;
    }

    const selfClosing = /\/\s*$/.test(rawAttributes);
    yield {
      closing: false,
      name,
      attrs: parseAttributes(rawAttributes),
      selfClosing,
      start,
      end: tagEnd,
    };
    index = tagEnd;

    if (RAW_TEXT_ELEMENTS.has(name)) {
      const closePattern = new RegExp(`</${name}\\s*>`, 'i');
      const rest = source.slice(index);
      const closeMatch = closePattern.exec(rest);
      index = closeMatch ? index + closeMatch.index : length;
    }
  }
}

/**
 * Найти все элементы с данным именем тега (включая вложенные одноимённые).
 * Возвращает {attrs, inner, start, end} в порядке появления в документе.
 */
export function findElements(html, tagName) {
  const source = String(html ?? '');
  const target = String(tagName).toLowerCase();
  const isVoid = VOID_ELEMENTS.has(target);
  const openStack = [];
  const elements = [];
  for (const token of tokenize(source)) {
    if (token.name !== target) continue;
    if (token.closing) {
      const opened = openStack.pop();
      if (!opened) continue;
      elements.push({
        attrs: opened.attrs,
        inner: source.slice(opened.end, token.start),
        start: opened.start,
        end: token.end,
      });
    } else if (isVoid || token.selfClosing) {
      elements.push({ attrs: token.attrs, inner: '', start: token.start, end: token.end });
    } else {
      openStack.push(token);
    }
  }
  elements.sort((a, b) => a.start - b.start);
  return elements;
}

/** Есть ли у элемента CSS-класс (проверка по токенам, как в BeautifulSoup). */
export function hasClass(attrs, className) {
  const value = attrs && attrs.class;
  if (!value) return false;
  return String(value).split(/\s+/).includes(className);
}

/**
 * Текст элемента, как get_text(" ", strip=True) в BeautifulSoup:
 * теги вырезаются, сущности декодируются, пробелы схлопываются.
 */
export function textOf(inner) {
  if (inner === null || inner === undefined) return null;
  const withoutComments = String(inner).replace(/<!--[\s\S]*?-->/g, ' ');
  const withoutTags = withoutComments.replace(/<[^>]*>/g, ' ');
  const text = decodeEntities(withoutTags).replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : null;
}

/** Абсолютный URL по правилам urljoin; пустые и некорректные ссылки → null. */
export function resolveUrl(base, href) {
  if (href === null || href === undefined) return null;
  const trimmed = String(href).trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed, base).href;
  } catch {
    return null;
  }
}
