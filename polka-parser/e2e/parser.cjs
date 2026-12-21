'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '@playwright/test');

const BASE = process.env.DEMO_URL || 'http://127.0.0.1:8010';
const ARTIFACTS = process.env.DEMO_ARTIFACTS || path.join(__dirname, '..', 'artifacts');
const OUT = process.env.E2E_DOWNLOADS || path.join(__dirname, '..', 'out');
const REPORT = path.join(ARTIFACTS, 'e2e-report.json');
fs.mkdirSync(ARTIFACTS, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

const report = {
  checkedAt: new Date().toISOString(),
  base: BASE,
  checks: [],
  screenshots: [],
  downloads: [],
  errors: [],
};

function check(ok, name) {
  report.checks.push({ name, ok: Boolean(ok) });
  console.log((ok ? '  ok  ' : '  FAIL ') + name);
}

function watch(page, label) {
  page.on('pageerror', (error) => report.errors.push(label + ': pageerror: ' + error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') report.errors.push(label + ': console: ' + message.text());
  });
}

async function waitReady(page) {
  await page.waitForFunction(() => {
    const select = document.querySelector('#category');
    return select && select.options.length > 1 && select.value !== '';
  });
  await page.evaluate(async () => { await document.fonts.ready; });
}

async function checkOverflow(page, label) {
  const info = await page.evaluate(() => {
    const width = window.innerWidth;
    const offenders = [];
    for (const element of document.querySelectorAll('body *')) {
      if (element.closest('.skip') || element.closest('.sr-only') || element.closest('thead')) continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) continue;
      if (rect.right > width + 1 || rect.left < -1) {
        const name = element.tagName.toLowerCase() + (element.id ? '#' + element.id : '') +
          (typeof element.className === 'string' && element.className ? '.' + element.className.split(' ')[0] : '');
        offenders.push(name + ' [' + Math.round(rect.left) + ', ' + Math.round(rect.right) + ']');
      }
    }
    return {
      width,
      scrollWidth: document.documentElement.scrollWidth,
      offenders: Array.from(new Set(offenders)).slice(0, 8),
    };
  });
  check(info.scrollWidth <= info.width, label + ': нет горизонтальной прокрутки (' + info.scrollWidth + ' <= ' + info.width + ')');
  check(info.offenders.length === 0,
    label + ': все видимые элементы в пределах ширины окна' +
    (info.offenders.length ? ', выход: ' + info.offenders.join('; ') : ''));
}

async function fillTravel(page) {
  await page.selectOption('#category', 'travel');
  await page.fill('#pages', '1');
  await page.fill('#max-price', '40');
  await page.selectOption('#min-rating', '0');
}

async function waitResults(page) {
  await page.locator('#result-area table.books:not(.skeleton-table)').waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Готово.'));
  await page.evaluate(async () => { await document.fonts.ready; });
}

async function waitImages(page) {
  await page.waitForFunction(() => {
    const images = Array.from(document.querySelectorAll('#result-area img.cover-image'));
    return images.length > 0 && images.every((image) => image.complete);
  }, null, { timeout: 30000 });
  await page.evaluate(async () => { await document.fonts.ready; });
}

async function scrollToTop(page, selector, offset) {
  await page.locator(selector).evaluate((element, shift) => {
    const top = element.getBoundingClientRect().top + window.scrollY - shift;
    window.scrollTo({ top, behavior: 'instant' });
  }, offset);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  watch(page, 'desktop');

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await waitReady(page);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  check(await page.title() === 'Полка: каталог книг в таблицу', 'заголовок страницы');
  check(await page.locator('#category option').count() === 10, 'загружены 10 категорий');
  check(await page.locator('#category').inputValue() === 'travel', 'по умолчанию выбраны Путешествия');
  await checkOverflow(page, '1440x900 до сбора');
  await page.screenshot({ path: path.join(ARTIFACTS, 'demo.png'), animations: 'disabled', fullPage: true });
  report.screenshots.push('demo.png');
  console.log('  png demo.png');

  let delayed = true;
  const delayRoute = async (route) => {
    if (delayed) {
      delayed = false;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    await route.continue();
  };
  await page.route('**/api/books', delayRoute);
  await fillTravel(page);
  await page.click('#submit-btn');
  await page.locator('#result-area table.skeleton-table').waitFor({ state: 'visible' });
  check(await page.locator('#result-area table.skeleton-table tbody tr').count() === 7, 'во время сбора виден скелетон таблицы');
  check(await page.locator('#submit-btn').isDisabled(), 'на время сбора кнопка запуска заблокирована');
  check((await page.locator('#submit-btn').innerText()).includes('Собираем'), 'на время сбора кнопка показывает действие');
  await waitResults(page);
  await page.unroute('**/api/books', delayRoute);

  const stats = await page.locator('#summary .summary-item').evaluateAll((items) =>
    Object.fromEntries(items.map((item) => [item.querySelector('dt').textContent, item.querySelector('dd').textContent])));
  console.log('  summary: ' + JSON.stringify(stats));
  check(stats['Найдено'] === '11', 'найдено 11 книг в категории Путешествия');
  check(stats['В выборке'] === '6', 'после фильтра до 40 GBP в выборке 6 книг');
  check(stats['Отфильтровано'] === '5', 'отфильтровано 5 книг');
  check(stats['Страниц'] === '1', 'получена одна страница каталога');
  check(await page.locator('#result-area table.books:not(.skeleton-table) tbody tr').count() === 6, 'в таблице 6 строк');
  const rows = await page.locator('#result-area table.books tbody tr').evaluateAll((items) => items.map((row) => ({
    title: row.querySelector('td.title a')?.textContent || '',
    href: row.querySelector('td.title a')?.href || '',
    price: row.querySelector('td.price')?.textContent || '',
    rating: row.querySelector('td.rating')?.textContent || '',
    stock: row.querySelector('td.stock')?.textContent || '',
  })));
  check(rows.every((row) => /^£\d+\.\d{2}$/.test(row.price) && Number(row.price.slice(1)) <= 40), 'все цены в фунтах, не выше 40');
  check(rows.every((row) => row.title.length > 0 && row.href.startsWith('https://books.toscrape.com/')), 'у всех книг есть название и ссылка на источник');
  check(rows.every((row) => /^[1-5]\/5$/.test(row.rating)), 'рейтинг показан числом от 1 до 5');
  check(rows.every((row) => row.stock.length > 0), 'наличие заполнено');
  check(await page.locator('#download-xlsx').isEnabled() && await page.locator('#download-csv').isEnabled(), 'после сбора доступны обе выгрузки');
  const statusText = await page.locator('#status').innerText();
  check(statusText.startsWith('Готово.') && statusText.includes('Сбор:') &&
    (statusText.includes('Данные получены с books.toscrape.com.') || statusText.includes('Ответ из памяти демо.')),
  'статус сообщает источник или кэш и время сбора');

  await scrollToTop(page, '#catalog', 16);
  await waitImages(page);
  check(await page.locator('#result-area img.cover-image').evaluateAll((images) =>
    images.length === 6 && images.every((image) => image.complete && image.naturalWidth > 0 && !image.hidden)),
  'загрузились все 6 обложек книг');
  await page.screenshot({ path: path.join(ARTIFACTS, 'result.png'), animations: 'disabled' });
  report.screenshots.push('result.png');
  console.log('  png result.png');

  for (const format of ['xlsx', 'csv']) {
    const button = page.locator('#download-' + format);
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const filename = download.suggestedFilename();
    const target = path.join(OUT, 'browser-travel.' + format);
    await download.saveAs(target);
    await page.waitForFunction((name) => document.querySelector('#download-status').textContent.includes(name), filename);
    const bytes = fs.statSync(target).size;
    report.downloads.push({
      format,
      filename,
      bytes,
      savedTo: path.relative(path.join(__dirname, '..'), target).split(path.sep).join('/'),
    });
    check(filename === 'polka-travel.' + format, format.toUpperCase() + ': браузер получил polka-travel.' + format);
    check(bytes > (format === 'xlsx' ? 3000 : 300), format.toUpperCase() + ': файл не пустой (' + bytes + ' байт)');
    check((await page.locator('#download-status').innerText()).includes('готов и передан браузеру'), format.toUpperCase() + ': интерфейс сообщил о готовности файла');
    check(await button.isEnabled(), format.toUpperCase() + ': кнопка снова доступна после скачивания');
  }

  let failOnce = true;
  const beforeFailure = report.errors.length;
  const failRoute = async (route) => {
    if (failOnce) {
      failOnce = false;
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { message: 'Источник временно недоступен. Проверка повтора.' } }),
      });
      return;
    }
    await route.continue();
  };
  await page.route('**/api/books', failRoute);
  await page.click('#submit-btn');
  await page.locator('#result-area .message-error').waitFor({ state: 'visible' });
  const errorText = await page.locator('#result-area .message-error').innerText();
  check(errorText.includes('Источник временно недоступен. Проверка повтора.'), 'ошибка сервера показана в блоке результата');
  check(errorText.includes('Повторить'), 'в ошибке есть кнопка повтора');
  check(await page.locator('#download-xlsx').isDisabled() && await page.locator('#download-csv').isDisabled(), 'после ошибки скачивание заблокировано');
  await page.locator('#result-area .message-error button').click();
  await waitResults(page);
  check(await page.locator('#result-area table.books:not(.skeleton-table) tbody tr').count() === 6, 'повтор после ошибки снова показывает 6 книг');
  await page.unroute('**/api/books', failRoute);
  const duringFailure = report.errors.splice(beforeFailure);
  const unexpectedFailureErrors = duringFailure.filter((item) => !item.includes('status of 503'));
  report.errors.push(...unexpectedFailureErrors);
  check(unexpectedFailureErrors.length === 0,
    'во время проверки ошибки возник только ожидаемый ответ 503' +
    (unexpectedFailureErrors.length ? ': ' + unexpectedFailureErrors.join('; ') : ''));

  await page.fill('#max-price', '0.01');
  await page.click('#submit-btn');
  await page.locator('#result-area .message-empty').waitFor({ state: 'visible', timeout: 30000 });
  check((await page.locator('#result-area .message-empty').innerText()).includes('В выборке нет книг'), 'пустая выборка показана отдельным сообщением');
  check((await page.locator('#result-area .message-empty').innerText()).includes('поднимите цену или снизьте минимальный рейтинг'), 'пустое состояние подсказывает, как ослабить фильтры');
  check(await page.locator('#result-area table.books').count() === 0, 'при пустой выборке таблица не показывается');
  await page.fill('#max-price', '40');
  await page.click('#submit-btn');
  await waitResults(page);
  check(await page.locator('#result-area table.books:not(.skeleton-table) tbody tr').count() === 6, 'после возврата фильтра снова видны 6 книг');

  await page.fill('#pages', '9');
  await page.click('#submit-btn');
  check((await page.locator('#form-error').innerText()).includes('от 1 до 5'), 'неверное число страниц отклонено с подсказкой');
  check(await page.locator('#result-area table.books:not(.skeleton-table) tbody tr').count() === 6, 'ошибка формы не стирает предыдущий результат');
  await page.fill('#pages', '1');

  for (const route of ['/api/docs', '/legal/offer', '/legal/privacy']) {
    const response = await page.request.get(BASE + route);
    check(response.status() === 200, route + ' открывается без ошибки');
  }
  const docs = await page.request.get(BASE + '/api/docs');
  check((await docs.text()).includes('Полка'), 'локальная справка API содержит название проекта');

  check(report.errors.length === 0, 'консоль и pageerror на десктопе без ошибок');
  await page.close();

  const sizes = [
    [360, 640],
    [390, 844],
    [768, 1024],
    [1280, 720],
    [1920, 1080],
  ];
  for (const [width, height] of sizes) {
    const mobile = await context.newPage();
    await mobile.setViewportSize({ width, height });
    const before = report.errors.length;
    watch(mobile, width + 'x' + height);
    await mobile.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await waitReady(mobile);
    await checkOverflow(mobile, width + 'x' + height + ' до сбора');
    await fillTravel(mobile);
    await mobile.click('#submit-btn');
    await waitResults(mobile);
    check(await mobile.locator('#result-area table.books:not(.skeleton-table) tbody tr').count() === 6, width + 'x' + height + ': таблица показывает 6 книг');
    await checkOverflow(mobile, width + 'x' + height + ' после сбора');
    check(report.errors.length === before, width + 'x' + height + ': консоль без ошибок');
    await mobile.close();
  }

  const failed = report.checks.filter((item) => !item.ok);
  report.failed = failed.length;
  report.total = report.checks.length;
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('Готово: проверок ' + report.checks.length + ', скриншотов ' + report.screenshots.length +
    ', ошибок ' + failed.length + (report.errors.length ? ', ошибок консоли ' + report.errors.length : ''));
  if (report.errors.length) console.log('Ошибки консоли:\n  ' + report.errors.join('\n  '));
  await browser.close();
  process.exit(failed.length || report.errors.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  report.errors.push(String(error && error.stack || error));
  report.failed = report.checks.filter((item) => !item.ok).length + 1;
  try {
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
  } catch (writeError) {
    console.error(writeError);
  }
  process.exit(1);
});
