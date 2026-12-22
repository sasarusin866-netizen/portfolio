// XLSX без внешних библиотек: OOXML в ZIP (stored).
// Листы, заголовки, стили, гиперссылки и сводка повторяют polka/exporters.py.
import {
  BOOKS_HEADERS,
  BOOKS_SHEET,
  BOOKS_WIDTHS,
  HEADER_FILL,
  HEADER_FONT_COLOR,
  HYPERLINK_FONT_COLOR,
  PRICE_FORMAT,
  SOURCE,
  SUMMARY_SHEET,
  SUMMARY_WIDTHS,
} from './config.js';
import { round2 } from './models.js';
import { buildZip } from './zip.js';

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';

// Индексы стилей в cellXfs (см. stylesXml ниже).
const STYLE = Object.freeze({
  default: 0,
  header: 1,
  price: 2,
  title: 3,
  hyperlink: 4,
  rating: 5,
  summaryLabel: 6,
  summaryValue: 7,
  summaryDate: 8,
});

const NOTE_TEXT =
  'Учебная выгрузка. Цену и наличие проверяйте на странице товара. ' +
  'Ссылки ведут на books.toscrape.com.';

/** Экранировать текст для XML 1.0 (убирая недопустимые управляющие символы). */
export function escapeXml(value) {
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '\uFFFD')
    .replace(/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '$1\uFFFD')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnName(index) {
  let name = '';
  let n = index;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function formatNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0';
  return Object.is(number, -0) ? '0' : String(number);
}

/** Таблица общих строк (sharedStrings.xml): одна строка — одна запись <si>. */
function createSharedStrings() {
  const values = [];
  const lookup = new Map();
  let references = 0;
  return {
    add(value) {
      const text = value === null || value === undefined ? '' : String(value);
      references += 1;
      const existing = lookup.get(text);
      if (existing !== undefined) return existing;
      const index = values.length;
      values.push(text);
      lookup.set(text, index);
      return index;
    },
    get length() {
      return values.length;
    },
    toXml() {
      const items = values
        .map((text) => `<si><t xml:space="preserve">${escapeXml(text)}</t></si>`)
        .join('');
      return (
        XML_DECL +
        `<sst xmlns="${NS_MAIN}" count="${references}" uniqueCount="${values.length}">${items}</sst>`
      );
    },
  };
}

function inlineStringsXml(strings) {
  return function textCell(ref, style, text) {
    const styleAttr = style ? ` s="${style}"` : '';
    return `<c r="${ref}"${styleAttr} t="s"><v>${strings.add(text)}</v></c>`;
  };
}

function numberCellXml(ref, style, value) {
  const styleAttr = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${styleAttr}><v>${formatNumber(value)}</v></c>`;
}

function emptyCellXml(ref, style) {
  const styleAttr = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${styleAttr}/>`;
}

function colsXml(widths) {
  const cols = widths
    .map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    .join('');
  return `<cols>${cols}</cols>`;
}

function pageMarginsXml() {
  return '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>';
}

function hyperlinksRelsXml(links) {
  const relationships = links
    .map(
      (link, index) =>
        `<Relationship Id="rId${index + 1}" Type="${NS_REL}/hyperlink" Target="${escapeXml(link.target)}" TargetMode="External"/>`,
    )
    .join('');
  return `${XML_DECL}<Relationships xmlns="${NS_PKG_REL}">${relationships}</Relationships>`;
}

function stylesXml() {
  const fonts = [
    '<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>',
    `<font><b/><sz val="11"/><color rgb="FF${HEADER_FONT_COLOR}"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>`,
    '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>',
    `<font><u/><sz val="11"/><color rgb="FF${HYPERLINK_FONT_COLOR}"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>`,
  ];
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    `<fill><patternFill patternType="solid"><fgColor rgb="FF${HEADER_FILL}"/><bgColor rgb="FF${HEADER_FILL}"/></patternFill></fill>`,
  ];
  const xfs = [
    // 0 — обычная ячейка
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    // 1 — заголовок: жирный, заливка E6DBC6, перенос, по центру по вертикали
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>',
    // 2 — числовая цена £#,##0.00
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    // 3 — название: перенос, по верху
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>',
    // 4 — гиперссылка: синий подчёркнутый текст
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    // 5 — рейтинг по центру
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf>',
    // 6 — подпись в сводке: жирный, по верху
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf>',
    // 7 — значение в сводке: перенос, по верху
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>',
    // 8 — дата сбора в сводке: текстовый формат "@", перенос, по верху
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>',
  ];
  return (
    XML_DECL +
    `<styleSheet xmlns="${NS_MAIN}">` +
    `<numFmts count="1"><numFmt numFmtId="164" formatCode="${escapeXml(PRICE_FORMAT)}"/></numFmts>` +
    `<fonts count="${fonts.length}">${fonts.join('')}</fonts>` +
    `<fills count="${fills.length}">${fills.join('')}</fills>` +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '<dxfs count="0"/>' +
    '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>' +
    '</styleSheet>'
  );
}

function summaryRows(result) {
  return [
    ['Источник', SOURCE],
    ['Категория', `${result.category_title} (${result.category})`],
    ['Запрошено страниц', result.pages],
    ['Получено страниц', result.pages_fetched],
    ['Дата сбора', result.collected_at],
    [
      'Максимальная цена, GBP',
      result.max_price === null || result.max_price === undefined ? 'без ограничения' : result.max_price,
    ],
    ['Минимальный рейтинг', result.min_rating],
    ['Найдено книг', result.found],
    ['Отфильтровано', result.filtered],
    ['В файле', result.books.length],
    ['Время сбора, с', round2(result.elapsed_seconds)],
    ['Примечание', NOTE_TEXT],
  ];
}

/**
 * Собрать XLSX (bytes).
 * @param {object} result — результат collectBooks (или совместимый объект).
 * @param {{date?: Date}} options — дата для метаданных ZIP/документа (для тестов).
 * @returns {Uint8Array}
 */
export function buildXlsx(result, { date = new Date() } = {}) {
  const books = Array.isArray(result.books) ? result.books : [];
  const strings = createSharedStrings();
  const stringCell = inlineStringsXml(strings);
  const links = [];

  // --- Лист «Книги» -----------------------------------------------------
  const headerCells = BOOKS_HEADERS.map((header, index) =>
    stringCell(`${columnName(index + 1)}1`, STYLE.header, header),
  ).join('');
  const bookRows = [`<row r="1" ht="24" customHeight="1" spans="1:${BOOKS_HEADERS.length}">${headerCells}</row>`];

  books.forEach((book, index) => {
    const row = index + 2;
    const cells = [];
    cells.push(stringCell(`A${row}`, STYLE.title, book.title ?? ''));
    if (book.price !== null && book.price !== undefined) {
      cells.push(numberCellXml(`B${row}`, STYLE.price, book.price));
    } else {
      cells.push(emptyCellXml(`B${row}`, STYLE.price));
    }
    if (book.rating !== null && book.rating !== undefined) {
      cells.push(numberCellXml(`C${row}`, STYLE.rating, book.rating));
    } else {
      cells.push(emptyCellXml(`C${row}`, STYLE.rating));
    }
    if (book.availability) cells.push(stringCell(`D${row}`, STYLE.default, book.availability));
    if (book.category) cells.push(stringCell(`E${row}`, STYLE.default, book.category));
    if (book.url) {
      cells.push(stringCell(`F${row}`, STYLE.hyperlink, book.url));
      links.push({ ref: `F${row}`, target: String(book.url) });
    }
    if (book.image_url) {
      cells.push(stringCell(`G${row}`, STYLE.hyperlink, book.image_url));
      links.push({ ref: `G${row}`, target: String(book.image_url) });
    }
    bookRows.push(`<row r="${row}" spans="1:${BOOKS_HEADERS.length}">${cells.join('')}</row>`);
  });

  const lastRow = Math.max(1, books.length + 1);
  const lastColumn = columnName(BOOKS_HEADERS.length);
  const hyperlinksXml =
    links.length > 0
      ? `<hyperlinks>${links.map((link, index) => `<hyperlink ref="${link.ref}" r:id="rId${index + 1}"/>`).join('')}</hyperlinks>`
      : '';

  const sheet1Xml =
    XML_DECL +
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    `<dimension ref="A1:${lastColumn}${lastRow}"/>` +
    '<sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0">' +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
    '</sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    colsXml(BOOKS_WIDTHS) +
    `<sheetData>${bookRows.join('')}</sheetData>` +
    `<autoFilter ref="A1:${lastColumn}${lastRow}"/>` +
    hyperlinksXml +
    pageMarginsXml() +
    '</worksheet>';

  // --- Лист «Сводка» ----------------------------------------------------
  const summary = summaryRows(result);
  const summaryRowsXml = summary.map(([label, value], index) => {
    const row = index + 1;
    const dateStyle = row === 5 ? STYLE.summaryDate : STYLE.summaryValue;
    const labelCell = stringCell(`A${row}`, STYLE.summaryLabel, label);
    const valueCell =
      typeof value === 'number'
        ? numberCellXml(`B${row}`, dateStyle, value)
        : stringCell(`B${row}`, dateStyle, value === null || value === undefined ? '' : String(value));
    return `<row r="${row}" spans="1:2">${labelCell}${valueCell}</row>`;
  });

  const sheet2Xml =
    XML_DECL +
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    `<dimension ref="A1:B${summary.length}"/>` +
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    colsXml(SUMMARY_WIDTHS) +
    `<sheetData>${summaryRowsXml.join('')}</sheetData>` +
    pageMarginsXml() +
    '</worksheet>';

  // --- Служебные части пакета ------------------------------------------
  const contentTypesXml =
    XML_DECL +
    `<Types xmlns="${NS_CONTENT_TYPES}">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>';

  const rootRelsXml =
    XML_DECL +
    `<Relationships xmlns="${NS_PKG_REL}">` +
    `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    `<Relationship Id="rId3" Type="${NS_REL}/extended-properties" Target="docProps/app.xml"/>` +
    '</Relationships>';

  const workbookXml =
    XML_DECL +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="18000"/></bookViews>' +
    `<sheets><sheet name="${escapeXml(BOOKS_SHEET)}" sheetId="1" r:id="rId1"/>` +
    `<sheet name="${escapeXml(SUMMARY_SHEET)}" sheetId="2" r:id="rId2"/></sheets>` +
    '</workbook>';

  const workbookRelsXml =
    XML_DECL +
    `<Relationships xmlns="${NS_PKG_REL}">` +
    `<Relationship Id="rId1" Type="${NS_REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="${NS_REL}/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="${NS_REL}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId4" Type="${NS_REL}/sharedStrings" Target="sharedStrings.xml"/>` +
    '</Relationships>';

  const stamp = date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const coreXml =
    XML_DECL +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:title>Полка — каталог книг</dc:title><dc:creator>Полка</dc:creator>' +
    '<cp:lastModifiedBy>Полка</cp:lastModifiedBy>' +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified>` +
    '</cp:coreProperties>';

  const appXml =
    XML_DECL +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>Полка — Cloudflare Worker</Application></Properties>';

  const entries = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'docProps/core.xml', data: coreXml },
    { name: 'docProps/app.xml', data: appXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/styles.xml', data: stylesXml() },
    { name: 'xl/sharedStrings.xml', data: strings.toXml() },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1Xml },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2Xml },
  ];
  if (links.length > 0) {
    entries.push({ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: hyperlinksRelsXml(links) });
  }
  return buildZip(entries, { date });
}

// Псевдоним в духе Python-экспортёра.
export const buildWorkbook = buildXlsx;
