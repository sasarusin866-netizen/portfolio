/* Сквозная проверка веб-песочницы «Заявки» в Chrome через Playwright.
 *
 * Запуск из папки bot-zayavki при уже работающем демо на 127.0.0.1:8020:
 *   node e2e/demo.cjs
 * Для запуска нужен пакет @playwright/test (npm install в папке e2e) либо
 * переменная PLAYWRIGHT_PATH с абсолютным путём к установленному пакету.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

let playwright;
const requested = process.env.PLAYWRIGHT_PATH || '@playwright/test';
try {
  playwright = require(requested);
} catch (error) {
  console.error('Не найден Playwright: ' + requested);
  console.error('Установите его командой npm install в папке e2e или задайте PLAYWRIGHT_PATH.');
  process.exit(1);
}
const { chromium } = playwright;

const BASE = process.env.DEMO_URL || 'http://127.0.0.1:8020';
const ARTIFACTS = process.env.DEMO_ARTIFACTS || path.join(__dirname, '..', 'artifacts');
const report = { base: BASE, startedAt: new Date().toISOString(), checks: [], screenshots: [], errors: [] };
fs.mkdirSync(ARTIFACTS, { recursive: true });

function check(condition, message) {
  if (!condition) throw new Error('Проверка не прошла: ' + message);
  report.checks.push(message);
  console.log('  ok  ' + message);
}

function watch(page, label, options) {
  const opts = options || {};
  const errors = [];
  page.on('pageerror', (error) => {
    if (!(opts.ignorePageError && opts.ignorePageError.test(String(error)))) errors.push(label + ': ' + error);
  });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (opts.ignoreConsole && opts.ignoreConsole.test(text)) return;
    errors.push(label + ' console: ' + text);
  });
  return errors;
}

async function screenshot(locator, name) {
  const file = path.join(ARTIFACTS, name);
  await locator.screenshot({ path: file, animations: 'disabled' });
  report.screenshots.push(name);
  console.log('  png ' + name);
  return file;
}

async function viewportScreenshot(page, selector, name) {
  const file = path.join(ARTIFACTS, name);
  const margin = 12;
  await page.locator(selector).evaluate((element) => {
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = await page.locator(selector).boundingBox();
  const clip = {
    x: Math.round(box.x - margin),
    y: Math.round(box.y - margin),
    width: Math.round(box.width + margin * 2),
    height: Math.round(box.height + margin * 2),
  };
  await page.screenshot({ path: file, clip, animations: 'disabled' });
  report.screenshots.push(name);
  console.log('  png ' + name);
  return file;
}

async function viewportPage(browser, width, height) {
  const context = await browser.newContext({
    viewport: { width, height },
    locale: 'ru-RU',
    timezoneId: 'Asia/Novosibirsk',
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const errors = watch(page, width + 'px');
  await page.goto(BASE, { waitUntil: 'load' });
  await page.locator('#chat-log button.js-inline:not([disabled])[data-data="svc:diagnostics"]').waitFor({
    state: 'visible', timeout: 15000,
  });
  return { context, page, errors };
}

async function overflow(page, label) {
  const result = await page.evaluate(() => {
    const doc = document.documentElement;
    const vw = window.innerWidth;
    const bad = [];
    for (const el of document.querySelectorAll('a, button, input, textarea, select, .entry, .msg-bubble, .panel, header, footer')) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || el.hidden) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > vw + 1 || rect.left < -1) {
        bad.push(el.tagName.toLowerCase() + '.' + (el.className || '') + ' ' + Math.round(rect.left) + '..' + Math.round(rect.right));
      }
    }
    return { vw, scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, bodyWidth: document.body.scrollWidth, bad: bad.slice(0, 10) };
  });
  check(result.scrollWidth <= result.clientWidth + 1, label + ': нет горизонтальной прокрутки страницы (' + result.scrollWidth + ' <= ' + result.clientWidth + ')');
  check(result.bad.length === 0, label + ': ни один видимый элемент не выходит за ширину окна' + (result.bad.length ? ' [' + result.bad.join('; ') + ']' : ''));
  return result;
}

async function waitInputReady(page) {
  await page.waitForFunction(() => {
    const input = document.querySelector('#chat-input');
    return input && !input.disabled && document.querySelector('#chat-send') && !document.querySelector('#chat-send').disabled;
  }, null, { timeout: 15000 });
}

async function book(page, name, phone) {
  await page.locator('#chat-log button.js-inline:not([disabled])[data-data="svc:diagnostics"]').click();
  const dates = page.locator('#chat-log button.js-inline:not([disabled])[data-data^="date:"]');
  await dates.first().waitFor({ state: 'visible' });
  const chosenDate = await dates.first().getAttribute('data-data');
  await dates.first().click();
  const times = page.locator('#chat-log button.js-inline:not([disabled])[data-data^="time:"]');
  await times.first().waitFor({ state: 'visible' });
  const chosenTime = await times.first().getAttribute('data-data');
  await times.first().click();
  await page.locator('#chat-log .msg-bot .msg-bubble', { hasText: 'Как к вам обращаться' }).waitFor();
  await waitInputReady(page);
  const input = page.locator('#chat-input');
  await input.fill(name);
  await input.press('Enter');
  await page.locator('#chat-log .msg-bot .msg-bubble', { hasText: 'Теперь оставьте телефон' }).waitFor();
  await page.locator('#chat-log .msg-user .msg-bubble', { hasText: name }).waitFor();
  await waitInputReady(page);
  await input.fill(phone);
  await input.press('Enter');
  const confirm = page.locator('#chat-log button.js-inline:not([disabled])[data-data="confirm"]');
  await confirm.waitFor({ state: 'visible' });
  await page.locator('#chat-log .msg-bot .msg-bubble', { hasText: 'Проверьте заявку' }).waitFor();
  let digits = phone.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('8')) digits = '7' + digits.slice(1);
  if (digits.length === 10) digits = '7' + digits;
  await page.locator('#chat-log .msg-bot .msg-bubble', { hasText: 'Телефон: +' + digits }).waitFor();
  await confirm.click();
  await page.locator('.entry-new[data-id="1"]').waitFor({ state: 'visible' });
  await page.locator('#chat-log .msg-bot .msg-bubble', { hasText: 'Заявка №1 создана' }).waitFor();
  await waitInputReady(page);
  return { chosenDate, chosenTime };
}

async function confirmAsAdmin(page, id) {
  await page.locator('.js-admin[data-data="adm:confirm:' + id + '"]').click();
  await page.locator('.entry-confirmed[data-id="' + id + '"]').waitFor({ state: 'visible' });
  await page.locator('#chat-log .msg-bot .msg-bubble', { hasText: 'Мастер подтвердил вашу запись №' + id }).waitFor({ state: 'visible', timeout: 8000 });
  await page.locator('#chat-log .msg-bot .msg-bubble', { hasText: 'Ждём вас.' }).waitFor({ state: 'visible' });
  const counts = await page.locator('#journal-counts').innerText();
  check(counts.includes('Новых: 0') && counts.includes('Подтверждено: 1'), 'журнал пересчитал статусы после подтверждения: ' + counts);
  check(await page.locator('.js-inline[data-data="my"]:not([disabled])').count() >= 1, 'в чат пришло уведомление с кнопкой «Мои записи»');
  await waitInputReady(page);
}

async function desktop(browser) {
  console.log('Десктоп 1440x900');
  const { context, page, errors } = await viewportPage(browser, 1440, 900);
  try {
    await overflow(page, '1440x900');
    await page.screenshot({ path: path.join(ARTIFACTS, 'overview.png') });
    report.screenshots.push('overview.png');
    const chosen = await book(page, 'Анна Петрова', '+7 913 123-45-67');
    check(/^date:\d{4}-\d{2}-\d{2}$/.test(chosen.chosenDate) && /^time:\d{2}:\d{2}$/.test(chosen.chosenTime), 'диалог предложил дату и время: ' + chosen.chosenDate + ', ' + chosen.chosenTime);
    check((await page.locator('#chat-log .msg-bot .msg-bubble').allInnerTexts()).some((text) => text.includes('Проверьте заявку')), 'перед подтверждением показана сводка заявки');
    const entry = await page.locator('.entry[data-id="1"]').innerText();
    check(entry.includes('Диагностика') && entry.includes('Анна Петрова') && entry.includes('+7 913 123-45-67') && entry.toLowerCase().includes('новая'), 'новая заявка появилась в журнале с контактами и статусом: ' + entry.replace(/\s+/g, ' '));
    check((await page.locator('#journal-counts').innerText()).includes('Новых: 1'), 'счётчик новых заявок равен 1');
    await viewportScreenshot(page, '#demo .demo-grid', 'demo.png');
    await page.locator('.js-admin[data-data="adm:cancel:1"]').waitFor({ state: 'visible' });
    await confirmAsAdmin(page, 1);
    check(await page.locator('.js-admin[data-data="adm:confirm:1"]').count() === 0, 'после подтверждения кнопка подтверждения исчезла');
    await viewportScreenshot(page, '#demo .demo-grid', 'confirmed.png');
    check(errors.length === 0, 'консоль десктопа без ошибок' + (errors.length ? ': ' + errors.join(' | ') : ''));
    if (errors.length) report.errors.push(...errors);
  } finally {
    await context.close();
  }
}

async function mobileFlow(browser, width, height, shotName) {
  console.log('Мобильный ' + width + 'x' + height);
  const { context, page, errors } = await viewportPage(browser, width, height);
  try {
    await overflow(page, width + 'x' + height + ' до записи');
    await book(page, 'Мария', '8 (913) 555-12-34');
    await overflow(page, width + 'x' + height + ' после записи');
    check(await page.locator('#chat-input').isEnabled(), width + ': поле ввода снова активно после записи');
    await confirmAsAdmin(page, 1);
    await overflow(page, width + 'x' + height + ' после подтверждения');
    await screenshot(page.locator('.chat-panel'), shotName);
    check(errors.length === 0, width + 'px: консоль без ошибок' + (errors.length ? ': ' + errors.join(' | ') : ''));
    if (errors.length) report.errors.push(...errors);
  } finally {
    await context.close();
  }
}

async function skeletonAndError(browser) {
  console.log('Скелетоны и ошибка сети');
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ru-RU', timezoneId: 'Asia/Novosibirsk' });
    const page = await context.newPage();
    const errors = watch(page, 'skeleton');
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/start', async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto(BASE, { waitUntil: 'load' });
    await page.locator('#chat-log .skeleton').first().waitFor({ state: 'visible' });
    check(await page.locator('#journal-list .skeleton').count() >= 1, 'во время запуска видны скелетоны чата и журнала');
    check(!(await page.locator('#chat-input').isEnabled()), 'пока диалог запускается, поле ввода недоступно');
    await screenshot(page.locator('#demo .demo-grid'), 'skeletons.png');
    release();
    await page.locator('#chat-log button.js-inline[data-data="svc:diagnostics"]').waitFor({ state: 'visible', timeout: 10000 });
    check(await page.locator('#chat-log .skeleton').count() === 0, 'после ответа скелетоны сменяются приветствием');
    check(errors.length === 0, 'консоль при медленном старте без ошибок');
    if (errors.length) report.errors.push(...errors);
    await context.close();
  }
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ru-RU', timezoneId: 'Asia/Novosibirsk' });
    const page = await context.newPage();
    const errors = watch(page, 'network-error', { ignoreConsole: /Failed to load resource|ERR_FAILED/ });
    let attempts = 0;
    await page.route('**/api/start', async (route) => {
      attempts += 1;
      if (attempts === 1) await route.abort('failed');
      else await route.continue();
    });
    await page.goto(BASE, { waitUntil: 'load' });
    await page.locator('#chat-error:not([hidden])').waitFor({ state: 'visible' });
    const errorText = await page.locator('#chat-error-text').innerText();
    check(errorText.includes('Сервер не отвечает'), 'сбой сети показан понятным сообщением: ' + errorText);
    check(await page.locator('#chat-retry').isEnabled(), 'кнопка повтора доступна');
    check(await page.locator('#chat-log .skeleton, #journal-list .skeleton').count() === 0, 'после сбоя заглушки загрузки убраны');
    check((await page.locator('#journal-list').innerText()).includes('Журнал не загрузился'), 'журнал сообщает, что данные не загружены');
    await screenshot(page.locator('#demo .demo-grid'), 'error.png');
    await page.locator('#chat-retry').click();
    await page.locator('#chat-log button.js-inline[data-data="svc:diagnostics"]').waitFor({ state: 'visible', timeout: 10000 });
    check(await page.locator('#chat-error').isHidden(), 'повтор после ошибки открыл новый диалог');
    check(await page.locator('#journal-counts').innerText() === 'Новых: 0 · Подтверждено: 0 · Отменено: 0', 'журнал загрузился после повтора');
    check(errors.length === 0, 'консоль при ожидаемом сетевом сбое без неожиданных ошибок' + (errors.length ? ': ' + errors.join(' | ') : ''));
    if (errors.length) report.errors.push(...errors);
    await context.close();
  }
}

async function responsive(browser) {
  for (const [width, height] of [[360, 640], [390, 844], [768, 1024], [1280, 720], [1920, 1080]]) {
    const { context, page, errors } = await viewportPage(browser, width, height);
    try {
      await overflow(page, width + 'x' + height + ' приветствие');
      check(errors.length === 0, width + 'x' + height + ': консоль без ошибок');
    } finally {
      await context.close();
    }
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    await desktop(browser);
    await mobileFlow(browser, 390, 844, 'mobile.png');
    await mobileFlow(browser, 360, 640, 'mobile-360.png');
    await skeletonAndError(browser);
    await responsive(browser);
    report.ok = report.errors.length === 0;
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(ARTIFACTS, 'e2e-report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('Готово: проверок ' + report.checks.length + ', скриншотов ' + report.screenshots.length + ', ошибок ' + report.errors.length);
    if (report.errors.length) process.exitCode = 1;
  } catch (error) {
    report.ok = false;
    report.failed = String(error && error.stack || error);
    fs.writeFileSync(path.join(ARTIFACTS, 'e2e-report.json'), JSON.stringify(report, null, 2) + '\n');
    console.error(error);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
