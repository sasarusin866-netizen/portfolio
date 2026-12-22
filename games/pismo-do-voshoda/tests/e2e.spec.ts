import { test, expect, type Page } from '@playwright/test';

/**
 * E2E-проверки production-сборки в Chrome через `pnpm test:e2e`.
 * Тестовый хук включён только в сборке с `?e2e=1` (см. src/main.ts).
 * До появления хука проверяется, что без параметра его нет.
 */

const snap = (page: Page) => page.evaluate(() => window.__PISMO__!.getState());

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  return errors;
}

async function gotoMenu(page: Page, query = '?e2e=1'): Promise<void> {
  await page.goto(`/${query}`);
  await page.locator('#screen-menu').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(120);
}

async function startWithEnter(page: Page): Promise<void> {
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await snap(page)).state, { timeout: 5000 }).toBe('playing');
}

async function layout(page: Page) {
  return page.evaluate(() => {
    const rect = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
    };
    const canvas = document.querySelector('#game') as HTMLCanvasElement;
    const overlay = [...document.querySelectorAll<HTMLElement>('.overlay')].find((el) => !el.hidden) ?? null;
    const panel = overlay?.querySelector<HTMLElement>('.panel') ?? null;
    const clipped: string[] = [];
    if (overlay && panel) {
      for (const el of overlay.querySelectorAll<HTMLElement>('.panel *')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < -0.5 || r.top < -0.5 || r.right > window.innerWidth + 0.5 || r.bottom > window.innerHeight + 0.5) {
          clipped.push(`${el.tagName}.${el.className}`);
        }
      }
    }
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      dpr: window.devicePixelRatio,
      scrollW: document.documentElement.scrollWidth,
      scrollH: document.documentElement.scrollHeight,
      frame: rect(document.querySelector('#frame')),
      stage: rect(document.querySelector('#stage')),
      canvas: {
        w: canvas.width,
        h: canvas.height,
        cssW: canvas.getBoundingClientRect().width,
        cssH: canvas.getBoundingClientRect().height,
        rendering: getComputedStyle(canvas).imageRendering,
        smoothing: canvas.getContext('2d')!.imageSmoothingEnabled,
      },
      panel: rect(panel),
      overlay: rect(overlay),
      clipped,
    };
  });
}

/** Кадр 16:9 целиком в экране и в сцене, без прокрутки, панель не обрезана. */
async function expectStageFits(page: Page, width: number, height: number) {
  const m = await layout(page);
  expect(m.vw).toBe(width);
  expect(m.vh).toBe(height);
  expect(m.scrollW).toBeLessThanOrEqual(width);
  expect(m.scrollH).toBeLessThanOrEqual(height);
  expect(m.frame).not.toBeNull();
  const f = m.frame!;
  const s = m.stage!;
  expect(f.x).toBeGreaterThanOrEqual(-0.5);
  expect(f.y).toBeGreaterThanOrEqual(-0.5);
  expect(f.right).toBeLessThanOrEqual(width + 0.5);
  expect(f.bottom).toBeLessThanOrEqual(height + 0.5);
  expect(f.w).toBeGreaterThanOrEqual(160);
  expect(f.h).toBeGreaterThanOrEqual(90);
  expect(Math.abs(f.w / f.h - 16 / 9)).toBeLessThan(0.02);
  expect(f.x).toBeGreaterThanOrEqual(s.x - 1);
  expect(f.y).toBeGreaterThanOrEqual(s.y - 1);
  expect(f.right).toBeLessThanOrEqual(s.right + 1);
  expect(f.bottom).toBeLessThanOrEqual(s.bottom + 1);
  if (m.panel) {
    const p = m.panel;
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.y).toBeGreaterThanOrEqual(0);
    expect(p.right).toBeLessThanOrEqual(width + 0.5);
    expect(p.bottom).toBeLessThanOrEqual(height + 0.5);
    expect(m.clipped).toEqual([]);
  }
  return m;
}

// ---------------------------------------------------------------------------
// 1. Production-сборка без тестового хука
// ---------------------------------------------------------------------------

test('прод: меню, шрифты, ссылки на документы и отсутствие хука без ?e2e=1', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/');
  await expect(page.locator('#screen-menu')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#screen-loading')).toBeHidden();
  await expect(page).toHaveTitle('Тихая слобода — Письмо до восхода');
  await expect(page.locator('h1')).toHaveText('Письмо до восхода');
  await expect(page.locator('#hud-time')).toHaveText('1:30');
  await expect(page.locator('#hud-letters')).toContainText('0');
  await expect(page.locator('#btn-pause')).toBeDisabled();
  await expect(page.locator('#btn-start')).toBeFocused();

  expect(await page.evaluate(() => typeof window.__PISMO__)).toBe('undefined');
  expect(await page.evaluate(() => typeof (window as unknown as Record<string, unknown>).__PISMO_DEBUG__)).toBe('undefined');

  // Локальные шрифты реально загружены, а не подменены системными.
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return {
      serif: document.fonts.check('700 24px "PT Serif"'),
      sans: document.fonts.check('400 16px "PT Sans"'),
      mono: document.fonts.check('400 12px "PT Mono"'),
      loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')),
    };
  });
  expect(fonts.serif).toBe(true);
  expect(fonts.sans).toBe(true);
  expect(fonts.mono).toBe(true);
  expect(fonts.loaded).toEqual(expect.arrayContaining(['PT Serif', 'PT Sans', 'PT Mono']));

  // Ссылки в подвале ведут на существующие страницы с содержанием.
  await expect(page.locator('footer a[href$="offer.html"]')).toHaveCount(1);
  await expect(page.locator('footer a[href$="privacy.html"]')).toHaveCount(1);
  const offer = await page.request.get('/offer.html');
  expect(offer.status()).toBe(200);
  expect(await offer.text()).toContain('Условия использования');
  const privacy = await page.request.get('/privacy.html');
  expect(privacy.status()).toBe(200);
  expect(await privacy.text()).toContain('Политика конфиденциальности');

  expect(await page.evaluate(() => document.fonts.status)).toBe('loaded');
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------------------
// 2. Адаптив: 360x640, 390x844, 768x1024, 1280x720, 1920x1080
// ---------------------------------------------------------------------------

const VIEWPORTS: Array<[number, number]> = [
  [360, 640],
  [390, 844],
  [768, 1024],
  [1280, 720],
  [1920, 1080],
];

for (const [w, h] of VIEWPORTS) {
  test(`адаптив ${w}x${h}: меню и сцена без прокрутки, канвас 16:9`, async ({ page }) => {
    const errors = watch(page);
    await page.setViewportSize({ width: w, height: h });
    await gotoMenu(page);

    const m = await expectStageFits(page, w, h);
    expect(m.panel).not.toBeNull();

    if (w === 360) await page.screenshot({ path: 'artifacts/narrow-360-menu.png' });
    if (w === 768) await page.screenshot({ path: 'artifacts/tablet-menu.png' });
    if (w === 1280) await page.screenshot({ path: 'artifacts/desktop-menu.png' });
    if (w === 1920) await page.screenshot({ path: 'artifacts/wide-menu.png' });

    await page.locator('#btn-start').click();
    await expect(page.locator('#screen-menu')).toBeHidden();

    const after = await expectStageFits(page, w, h);
    expect(after.panel).toBeNull();
    const c = after.canvas;
    // Пиксель-арт: буфер кратен внутреннему кадру 384x216 и не меньше CSS-размера.
    expect(c.w % 384).toBe(0);
    expect(c.h % 216).toBe(0);
    const k = c.w / 384;
    expect(k).toBe(Math.round(k));
    expect(k).toBeGreaterThanOrEqual(1);
    expect(k).toBeLessThanOrEqual(6);
    expect(c.h).toBe(216 * k);
    expect(c.w).toBeGreaterThanOrEqual(c.cssW - 0.5);
    expect(c.h).toBeGreaterThanOrEqual(c.cssH - 0.5);
    expect(c.rendering).toBe('pixelated');
    expect(c.smoothing).toBe(false);
    // Ограничение DPR <= 2: буфер не раздут больше чем примерно вдвое относительно CSS-пикселей.
    expect(c.w).toBeLessThanOrEqual(c.cssW * 2 + 384);
    if (w === 768) await page.screenshot({ path: 'artifacts/tablet-play.png' });
    if (w === 1920) await page.screenshot({ path: 'artifacts/wide-play.png' });

    // Тач-кнопки на устройствах без касания не показываются.
    await expect(page.locator('#btn-left')).toBeHidden();
    await expect(page.locator('#btn-jump')).toBeHidden();

    expect(errors).toEqual([]);
  });
}

// ---------------------------------------------------------------------------
// 3. Клавиатура, пауза, авто-пауза, рестарт
// ---------------------------------------------------------------------------

test('клавиатура: Enter, бег, прыжок, Escape, P, кнопки паузы, blur и рестарт', async ({ page }) => {
  const errors = watch(page);
  await gotoMenu(page);
  await expect(page.locator('#btn-start')).toBeFocused();
  await startWithEnter(page);

  const start = await snap(page);
  expect(start.state).toBe('playing');
  expect(start.letters).toBe(0);
  expect(start.timeLimit).toBe(90);
  expect(start.timeLeft).toBeGreaterThan(85);
  expect(start.timeLeft).toBeLessThanOrEqual(90);
  await expect(page.locator('#btn-pause')).toBeEnabled();

  // Бег вправо: x растёт, скорость направлена вправо.
  // Замер до ящика на x=96: вплотную к нему герой останавливается.
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(260);
  const running = await snap(page);
  expect(running.x).toBeGreaterThan(start.x + 12);
  expect(running.x).toBeLessThan(84);
  expect(running.vx).toBeGreaterThan(0);

  // Прыжок с удержанием: поднимаемся над землёй.
  await page.keyboard.down('Space');
  await page.waitForTimeout(110);
  const air = await snap(page);
  expect(air.y).toBeLessThan(running.y - 8);
  expect(air.vy).toBeLessThan(0);
  expect(air.onGround).toBe(false);
  await page.keyboard.up('Space');
  await page.keyboard.up('KeyD');
  await expect.poll(async () => (await snap(page)).onGround, { timeout: 5000 }).toBe(true);

  // Escape → пауза, таймер и позиция стоят.
  await page.keyboard.press('Escape');
  await expect(page.locator('#screen-pause')).toBeVisible();
  const paused = await snap(page);
  expect(paused.state).toBe('paused');
  expect(paused.phase).toBe('paused');
  await expect(page.locator('#btn-resume')).toBeFocused();
  await expect(page.locator('#btn-pause')).toBeDisabled();
  await expect(page.locator('#pause-info')).toContainText('Собрано писем: 0 из 3');
  await page.screenshot({ path: 'artifacts/desktop-pause.png' });
  await page.waitForTimeout(350);
  const stillPaused = await snap(page);
  expect(stillPaused.timeLeft).toBe(paused.timeLeft);
  expect(stillPaused.x).toBe(paused.x);
  expect(stillPaused.elapsed).toBe(paused.elapsed);

  // P снимает паузу.
  await page.keyboard.press('KeyP');
  await expect(page.locator('#screen-pause')).toBeHidden();
  expect((await snap(page)).state).toBe('playing');

  // Потеря фокуса окна ставит игру на паузу.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.locator('#screen-pause')).toBeVisible();
  expect((await snap(page)).state).toBe('paused');

  // Enter на сфокусированной основной кнопке «Продолжить» возобновляет игру.
  await expect(page.locator('#btn-resume')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await snap(page)).state).toBe('playing');

  // Кнопка паузы в HUD, затем рестарт из панели.
  await page.locator('#btn-pause').click();
  await expect(page.locator('#screen-pause')).toBeVisible();
  await expect.poll(async () => (await snap(page)).state).toBe('paused');
  await page.locator('#btn-pause-restart').click();
  await expect.poll(async () => (await snap(page)).state).toBe('playing');
  await expect(page.locator('#screen-pause')).toBeHidden();
  const restarted = await snap(page);
  expect(restarted.elapsed).toBeLessThan(1);
  expect(restarted.letters).toBe(0);
  expect(restarted.checkpoint).toBe(0);
  expect(restarted.deaths).toBe(0);
  expect(restarted.timeLeft).toBeGreaterThan(88);
  expect(restarted.x).toBeGreaterThanOrEqual(40);
  expect(restarted.x).toBeLessThanOrEqual(60);

  // «В меню» из паузы возвращает стартовый экран.
  await page.keyboard.press('Escape');
  await page.locator('#btn-pause-menu').click();
  await expect(page.locator('#screen-menu')).toBeVisible();
  expect((await snap(page)).state).toBe('menu');
  await expect(page.locator('#btn-start')).toBeFocused();

  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------------------
// 4. Письма, победа, рекорд, повторная смена
// ---------------------------------------------------------------------------

test('письма, победа, рекорд в localStorage и повторная смена', async ({ page }) => {
  const errors = watch(page);
  await gotoMenu(page);
  await startWithEnter(page);

  const level = await page.evaluate(() => window.__PISMO__!.level);
  expect(level.letters).toHaveLength(3);
  for (let i = 0; i < level.letters.length; i++) {
    const l = level.letters[i];
    await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [l.x - 6, l.y - 40] as [number, number]);
    await expect.poll(async () => (await snap(page)).letters, { timeout: 5000 }).toBe(i + 1);
  }

  // Ящик без писем не засчитывает победу (проверено отдельно юнитами), здесь письма уже собраны.
  await page.evaluate(() => window.__PISMO__!.teleport(1082, 146));
  await expect(page.locator('#screen-win')).toBeVisible({ timeout: 5000 });
  const won = await snap(page);
  expect(won.state).toBe('won');
  expect(won.phase).toBe('won');
  expect(won.letters).toBe(3);
  expect(['S', 'A', 'B']).toContain(won.rank);
  expect(won.newBest).toBe(true);

  const timeText = (await page.locator('#win-time').textContent())?.trim();
  const bestText = (await page.locator('#win-best').textContent())?.trim();
  const rankText = (await page.locator('#win-rank').textContent())?.trim();
  const titleText = (await page.locator('#win-rank-title').textContent())?.trim();
  expect(timeText).toMatch(/^\d+\.\d с$/);
  expect(bestText).toMatch(/^\d+\.\d с$/);
  // Время в интерфейсе округлено до десятых; допускаем расхождение на границе округления.
  const shownTime = Number.parseFloat(timeText ?? '');
  const shownBest = Number.parseFloat(bestText ?? '');
  expect(Math.abs(shownTime - won.elapsed)).toBeLessThan(0.11);
  expect(Math.abs(shownBest - won.elapsed)).toBeLessThan(0.11);
  expect(rankText).toBe(won.rank);
  expect(titleText && titleText.length > 3).toBe(true);
  await expect(page.locator('#win-summary')).toContainText(timeText!);
  await expect(page.locator('#win-record')).toBeVisible();
  await expect(page.locator('#btn-win-next')).toBeFocused();

  // Витринный artifacts/desktop-win.png снимает scripts/qa-bot.mjs честным проходом.
  // Этот тест использует телепорт, поэтому его экран победы в artifacts не сохраняется.

  const rawBest = await page.evaluate(() => localStorage.getItem('pismo.v1.best'));
  expect(rawBest).not.toBeNull();
  const storedBest = Number(rawBest);
  expect(Number.isFinite(storedBest)).toBe(true);
  expect(storedBest).toBeGreaterThan(0);
  expect(storedBest).toBeCloseTo(won.best!, 2);
  expect(storedBest).toBeCloseTo(won.elapsed, 1);

  // «Повторить район» запускает новую смену, рекорд остаётся.
  await page.locator('#btn-win-again').click();
  await expect.poll(async () => (await snap(page)).state).toBe('playing');
  const again = await snap(page);
  expect(again.letters).toBe(0);
  expect(again.timeLeft).toBeGreaterThan(85);
  expect(again.checkpoint).toBe(0);
  expect(again.best).toBeCloseTo(storedBest, 2);

  // После перезагрузки рекорд читается из localStorage.
  await page.reload();
  await page.locator('#screen-menu').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(120);
  const reloaded = await snap(page);
  expect(reloaded.state).toBe('menu');
  expect(reloaded.best).toBeCloseTo(storedBest, 2);
  expect(await page.evaluate(() => localStorage.getItem('pismo.v1.best'))).toBe(rawBest);

  // Чужой рекорд лучше нашего времени: забег не становится новым рекордом.
  await page.evaluate(() => localStorage.setItem('pismo.v1.best', '1'));
  await page.reload();
  await page.locator('#screen-menu').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(120);
  expect((await snap(page)).best).toBe(1);
  await startWithEnter(page);
  for (let i = 0; i < level.letters.length; i++) {
    const l = level.letters[i];
    await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [l.x - 6, l.y - 40] as [number, number]);
    await expect.poll(async () => (await snap(page)).letters, { timeout: 5000 }).toBe(i + 1);
  }
  await page.evaluate(() => window.__PISMO__!.teleport(1082, 146));
  await expect(page.locator('#screen-win')).toBeVisible({ timeout: 5000 });
  const worse = await snap(page);
  expect(worse.elapsed).toBeGreaterThan(1);
  expect(worse.newBest).toBe(false);
  await expect(page.locator('#win-record')).toBeHidden();
  expect((await page.locator('#win-best').textContent())?.trim()).toBe('1.0 с');
  await expect(page.locator('#win-rank')).toHaveText('S');
  expect(await page.evaluate(() => localStorage.getItem('pismo.v1.best'))).toBe('1');

  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------------------
// 5. Поражение по таймеру
// ---------------------------------------------------------------------------

test('таймер: поражение, экран итога и рестарт основной кнопкой', async ({ page }) => {
  const errors = watch(page);
  await gotoMenu(page);
  await startWithEnter(page);

  // Красивый игровой кадр для портфолио: герой у первого фонаря.
  await page.evaluate(() => window.__PISMO__!.teleport(300, 150));
  await page.waitForTimeout(900);
  await page.screenshot({ path: 'artifacts/desktop-play.png' });
  const mid = await snap(page);
  expect(mid.state).toBe('playing');
  expect(mid.checkpoint).toBe(1);

  await page.evaluate(() => window.__PISMO__!.setTimeLeft(0.05));
  await expect(page.locator('#screen-lose')).toBeVisible({ timeout: 5000 });
  const lost = await snap(page);
  expect(lost.state).toBe('lost');
  expect(lost.phase).toBe('lost');
  expect(lost.timeLeft).toBe(0);
  await expect(page.locator('#lose-summary')).toHaveText('Собрано писем: 0 из 3.');
  await expect(page.locator('#btn-lose-again')).toBeFocused();
  await expect(page.locator('#btn-pause')).toBeDisabled();
  await page.screenshot({ path: 'artifacts/desktop-lose.png' });

  await page.keyboard.press('Enter');
  await expect.poll(async () => (await snap(page)).state).toBe('playing');
  const fresh = await snap(page);
  expect(fresh.letters).toBe(0);
  expect(fresh.deaths).toBe(0);
  expect(fresh.timeLeft).toBeGreaterThan(85);

  // «В меню» с экрана поражения.
  await page.evaluate(() => window.__PISMO__!.setTimeLeft(0.05));
  await expect(page.locator('#screen-lose')).toBeVisible({ timeout: 5000 });
  await page.locator('#btn-lose-menu').click();
  await expect(page.locator('#screen-menu')).toBeVisible();

  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------------------
// 6. Вода, смерть и возврат к чекпоинту
// ---------------------------------------------------------------------------

test('вода: смерть, счётчик, возврат на последний чекпоинт', async ({ page }) => {
  const errors = watch(page);
  await gotoMenu(page);
  await startWithEnter(page);
  const level = await page.evaluate(() => window.__PISMO__!.level);
  const water = level.water[0];

  // Падение в первую воду: возврат на старт, письма и таймер не сбрасываются.
  await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [water.x + 10, 140] as [number, number]);
  await expect.poll(async () => (await snap(page)).deaths, { timeout: 5000 }).toBe(1);
  const first = await snap(page);
  expect(first.state).toBe('playing');
  expect(first.x).toBeCloseTo(level.spawn.x - 6, 1);
  expect(first.y).toBeCloseTo(154, 1);
  expect(first.onGround).toBe(true);
  expect(first.checkpoint).toBe(0);
  expect(first.letters).toBe(0);
  expect(first.timeLeft).toBeLessThan(90);

  // Дошли до первого фонаря (чекпоинт 1).
  await page.evaluate(() => window.__PISMO__!.teleport(306, 150));
  await page.waitForFunction(() => {
    const s = window.__PISMO__?.getState();
    return !!s && s.checkpoint === 1 && s.onGround;
  });
  expect((await snap(page)).deaths).toBe(1);

  // Вторая вода: возврат уже к чекпоинту, а не на старт.
  const water2 = level.water[1];
  await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [water2.x + 10, 140] as [number, number]);
  await expect.poll(async () => (await snap(page)).deaths, { timeout: 5000 }).toBe(2);
  const second = await snap(page);
  expect(second.state).toBe('playing');
  expect(second.checkpoint).toBe(1);
  expect(second.x).toBeCloseTo(level.checkpoints[0].x - 6, 1);
  expect(second.x).toBeGreaterThan(200);
  expect(second.onGround).toBe(true);

  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------------------
// 7. Звук: mute в localStorage
// ---------------------------------------------------------------------------

test('звук: mute переключается кнопкой, сохраняется после перезагрузки', async ({ page }) => {
  const errors = watch(page);
  await gotoMenu(page);
  const sound = page.locator('#btn-sound');
  await expect(sound).toHaveText('Звук: вкл');
  await expect(sound).toHaveAttribute('aria-pressed', 'false');

  await sound.click();
  await expect(sound).toHaveText('Звук: выкл');
  await expect(sound).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('pismo.v1.mute'))).toBe('1');
  expect((await snap(page)).muted).toBe(true);

  // Настройка читается после перезагрузки.
  await page.reload();
  await page.locator('#screen-menu').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(120);
  await expect(sound).toHaveText('Звук: выкл');
  await expect(sound).toHaveAttribute('aria-pressed', 'true');
  expect((await snap(page)).muted).toBe(true);

  // Включаем обратно и проверяем управление с клавиатуры (M).
  await sound.click();
  await expect(sound).toHaveText('Звук: вкл');
  expect(await page.evaluate(() => localStorage.getItem('pismo.v1.mute'))).toBe('0');
  await page.keyboard.press('KeyM');
  await expect(sound).toHaveText('Звук: выкл');
  expect(await page.evaluate(() => localStorage.getItem('pismo.v1.mute'))).toBe('1');
  await page.keyboard.press('KeyM');
  await expect(sound).toHaveText('Звук: вкл');
  expect((await snap(page)).muted).toBe(false);

  // Игра со включённым звуком запускается без ошибок консоли (WebAudio после жеста).
  // Фокус сейчас на кнопке звука, поэтому старт кликом по основной кнопке.
  await page.locator('#btn-start').click();
  await expect.poll(async () => (await snap(page)).state).toBe('playing');
  await page.keyboard.down('KeyD');
  await page.keyboard.press('Space');
  await page.waitForTimeout(250);
  await page.keyboard.up('KeyD');
  await expect.poll(async () => (await snap(page)).state).toBe('playing');
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------------------
// 7b. Музыка победы: настоящий AAC в Chrome, ровно один запуск и 15 секунд
// ---------------------------------------------------------------------------

test('музыка: начинается на победе, замирает без фокуса, звучит 15 секунд и сбрасывается', async ({ page }) => {
  test.setTimeout(70_000);
  const errors = watch(page);
  const musicResponses: Array<{ url: string; status: number; contentType: string }> = [];
  page.on('response', (response) => {
    if (response.url().includes('victory-15s.m4a')) {
      musicResponses.push({
        url: response.url(),
        status: response.status(),
        contentType: response.headers()['content-type'] ?? '',
      });
    }
  });
  await gotoMenu(page);
  await startWithEnter(page);
  expect((await snap(page)).music).toEqual({ state: 'idle', elapsed: 0, seconds: 15, plays: 0 });

  const level = await page.evaluate(() => window.__PISMO__!.level);
  for (let i = 0; i < level.letters.length; i++) {
    const letter = level.letters[i];
    await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [letter.x - 6, letter.y - 40] as [number, number]);
    await expect.poll(async () => (await snap(page)).letters, { timeout: 5000 }).toBe(i + 1);
  }
  await page.evaluate(() => window.__PISMO__!.teleport(1082, 146));
  await expect(page.locator('#screen-win')).toBeVisible({ timeout: 5000 });
  await expect.poll(async () => (await snap(page)).music.state, { timeout: 5000 }).toBe('playing');
  const first = (await snap(page)).music;
  expect(first.plays).toBe(1);
  expect(first.seconds).toBe(15);
  expect(first.elapsed).toBeGreaterThanOrEqual(0);
  expect(musicResponses).toHaveLength(1);
  expect(musicResponses[0].status).toBe(200);
  expect(musicResponses[0].contentType).toContain('audio/mp4');

  await page.waitForTimeout(550);
  const advanced = (await snap(page)).music;
  expect(advanced.elapsed).toBeGreaterThan(first.elapsed + 0.35);
  expect(advanced.elapsed).toBeLessThan(5);
  expect(advanced.plays).toBe(1);

  // В карточке победы потеря фокуса ставит WebAudio на удержание, а не сбрасывает запись.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(180);
  const held = (await snap(page)).music;
  expect(held.state).toBe('playing');
  await page.waitForTimeout(500);
  const heldLater = (await snap(page)).music;
  expect(heldLater.elapsed).toBeCloseTo(held.elapsed, 2);
  expect(heldLater.plays).toBe(1);

  // Возврат фокуса и почти мгновенная потеря снова: незавершённый resume()
  // не должен оставить музыку звучать в фоне.
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('blur'));
  });
  await page.waitForTimeout(500);
  const heldAfterBlink = (await snap(page)).music;
  expect(heldAfterBlink.elapsed).toBeCloseTo(heldLater.elapsed, 2);
  expect(heldAfterBlink.plays).toBe(1);

  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(520);
  const resumed = (await snap(page)).music;
  expect(resumed.elapsed).toBeGreaterThan(heldAfterBlink.elapsed + 0.3);
  expect(resumed.plays).toBe(1);

  await page.locator('#btn-sound').click();
  expect((await snap(page)).muted).toBe(true);
  expect((await snap(page)).music.state).toBe('playing');
  await page.locator('#btn-sound').click();
  expect((await snap(page)).muted).toBe(false);

  await expect.poll(async () => (await snap(page)).music.state, { timeout: 20_000 }).toBe('ended');
  const ended = (await snap(page)).music;
  expect(ended).toEqual({ state: 'ended', elapsed: 15, seconds: 15, plays: 1 });
  await page.waitForTimeout(250);
  expect((await snap(page)).music).toEqual(ended);

  // Повторная смена — новый запуск с нуля; выход в меню и новая партия его отменяют.
  await page.locator('#btn-win-again').click();
  await expect.poll(async () => (await snap(page)).state).toBe('playing');
  expect((await snap(page)).music).toEqual({ state: 'idle', elapsed: 0, seconds: 15, plays: 1 });
  await page.keyboard.press('Escape');
  await expect(page.locator('#screen-pause')).toBeVisible();
  await page.locator('#btn-pause-menu').click();
  await expect(page.locator('#screen-menu')).toBeVisible();
  expect((await snap(page)).music.state).toBe('idle');
  expect(musicResponses).toHaveLength(1);
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------------------
// 8. Мобильный сценарий: касания, кнопки, оверлеи
// ---------------------------------------------------------------------------

test.describe('мобильный 390x844 (DPR 2, touch)', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  test('тач-кнопки не меньше 44px, не перекрывают кадр, управляют героем', async ({ page, context }) => {
    const errors = watch(page);
    await gotoMenu(page);
    expect(await page.evaluate(() => document.body.classList.contains('is-touch'))).toBe(true);
    await expect(page.locator('#btn-left')).toBeDisabled();
    await expect(page.locator('#btn-jump')).toBeDisabled();
    const menu = await expectStageFits(page, 390, 844);
    expect(menu.dpr).toBe(2);
    expect(menu.panel).not.toBeNull();
    await page.screenshot({ path: 'artifacts/mobile-menu.png' });

    await page.locator('#btn-start').tap();
    await expect.poll(async () => (await snap(page)).state).toBe('playing');
    await expect(page.locator('#btn-left')).toBeEnabled();
    await expect(page.locator('#btn-jump')).toBeEnabled();
    const m = await expectStageFits(page, 390, 844);
    expect(m.panel).toBeNull();

    const boxes = await page.evaluate(() => {
      const rect = (id: string) => {
        const r = document.querySelector(id)!.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
      };
      return { frame: rect('#frame'), left: rect('#btn-left'), right: rect('#btn-right'), jump: rect('#btn-jump') };
    });
    for (const [name, b] of Object.entries(boxes)) {
      if (name === 'frame') continue;
      expect(b.w).toBeGreaterThanOrEqual(44);
      expect(b.h).toBeGreaterThanOrEqual(44);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.right).toBeLessThanOrEqual(390 + 0.5);
      expect(b.bottom).toBeLessThanOrEqual(844 + 0.5);
      // Кнопки находятся под канвасом, а не поверх него.
      expect(b.y).toBeGreaterThanOrEqual(boxes.frame.bottom - 0.5);
    }
    expect(boxes.left.right).toBeLessThanOrEqual(boxes.right.x + 1);
    expect(boxes.right.right).toBeLessThanOrEqual(boxes.jump.x + 1);

    // Канвас: буфер кратен 384x216, DPR ограничен двумя.
    const cv = m.canvas;
    expect(cv.w % 384).toBe(0);
    expect(cv.h % 216).toBe(0);
    expect(cv.w).toBeGreaterThanOrEqual(cv.cssW - 0.5);
    expect(cv.w / cv.cssW).toBeGreaterThan(1.8);
    expect(cv.w / cv.cssW).toBeLessThan(2.6);
    expect(cv.rendering).toBe('pixelated');
    expect(cv.smoothing).toBe(false);

    await page.waitForTimeout(400);
    await page.screenshot({ path: 'artifacts/mobile-play.png' });

    // Настоящие касания через CDP: удержание «Вправо».
    const cdp = await context.newCDPSession(page);
    const center = async (selector: string) => {
      const b = await page.locator(selector).boundingBox();
      if (!b) throw new Error(`Нет кнопки ${selector}`);
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const right = await center('#btn-right');
    const before = await snap(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: right.x, y: right.y, id: 1 }] });
    await expect(page.locator('#btn-right')).toHaveClass(/is-down/);
    await page.waitForTimeout(450);
    const moved = await snap(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(moved.x).toBeGreaterThan(before.x + 20);
    await expect(page.locator('#btn-right')).not.toHaveClass(/is-down/);
    await expect.poll(async () => Math.abs((await snap(page)).vx), { timeout: 3000 }).toBeLessThan(1);

    // Касание «Влево» двигает обратно.
    const left = await center('#btn-left');
    const atLeft = await snap(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: left.x, y: left.y, id: 2 }] });
    await page.waitForTimeout(350);
    const wentLeft = await snap(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(wentLeft.x).toBeLessThan(atLeft.x - 10);

    // Удержание «Прыжок»: герой отрывается от земли.
    await expect.poll(async () => (await snap(page)).onGround, { timeout: 3000 }).toBe(true);
    const grounded = await snap(page);
    const jump = await center('#btn-jump');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: jump.x, y: jump.y, id: 3 }] });
    await page.waitForTimeout(100);
    const up = await snap(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(up.y).toBeLessThan(grounded.y - 6);
    expect(up.vy).toBeLessThan(0);
    expect(up.onGround).toBe(false);
    await expect.poll(async () => (await snap(page)).onGround, { timeout: 3000 }).toBe(true);

    expect(errors).toEqual([]);
  });

  test('победа на телефоне: экран итога помещается, «Ещё раз» работает касанием', async ({ page }) => {
    const errors = watch(page);
    await gotoMenu(page);
    await page.locator('#btn-start').tap();
    await expect.poll(async () => (await snap(page)).state).toBe('playing');
    const level = await page.evaluate(() => window.__PISMO__!.level);
    for (let i = 0; i < level.letters.length; i++) {
      const l = level.letters[i];
      await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [l.x - 6, l.y - 40] as [number, number]);
      await expect.poll(async () => (await snap(page)).letters, { timeout: 5000 }).toBe(i + 1);
    }
    await page.evaluate(() => window.__PISMO__!.teleport(1082, 146));
    await expect(page.locator('#screen-win')).toBeVisible({ timeout: 5000 });
    const won = await snap(page);
    expect(won.state).toBe('won');
    await expect(page.locator('#btn-win-next')).toBeFocused();
    await page.waitForTimeout(200);
    const m = await expectStageFits(page, 390, 844);
    expect(m.panel).not.toBeNull();
    await page.screenshot({ path: 'artifacts/mobile-win.png' });

    await page.locator('#btn-win-again').tap();
    await expect.poll(async () => (await snap(page)).state).toBe('playing');
    expect((await snap(page)).letters).toBe(0);

    await page.locator('#btn-pause').tap();
    await expect(page.locator('#screen-pause')).toBeVisible();
    await expectStageFits(page, 390, 844);
    await page.locator('#btn-pause-menu').tap();
    await expect(page.locator('#screen-menu')).toBeVisible();

    expect(errors).toEqual([]);
  });
});

test.describe('мобильный 360x640 (DPR 2, touch)', () => {
  test.use({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  test('узкий экран: всё помещается на всех экранах', async ({ page }) => {
    const errors = watch(page);
    await gotoMenu(page);
    const menu = await expectStageFits(page, 360, 640);
    expect(menu.panel).not.toBeNull();
    await page.screenshot({ path: 'artifacts/narrow-360-menu.png' });

    await page.locator('#btn-start').tap();
    await expect.poll(async () => (await snap(page)).state).toBe('playing');
    const play = await expectStageFits(page, 360, 640);
    expect(play.panel).toBeNull();
    const touch = await page.evaluate(() => {
      const ids = ['#btn-left', '#btn-right', '#btn-jump', '#frame'];
      return Object.fromEntries(
        ids.map((id) => {
          const r = document.querySelector(id)!.getBoundingClientRect();
          return [id, { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }];
        }),
      ) as Record<string, { x: number; y: number; w: number; h: number; right: number; bottom: number }>;
    });
    expect(touch['#frame'].bottom).toBeLessThanOrEqual(640);
    for (const id of ['#btn-left', '#btn-right', '#btn-jump']) {
      expect(touch[id].w).toBeGreaterThanOrEqual(44);
      expect(touch[id].h).toBeGreaterThanOrEqual(44);
      expect(touch[id].y).toBeGreaterThanOrEqual(touch['#frame'].bottom - 0.5);
      expect(touch[id].bottom).toBeLessThanOrEqual(640 + 0.5);
      expect(touch[id].x).toBeGreaterThanOrEqual(0);
      expect(touch[id].right).toBeLessThanOrEqual(360 + 0.5);
    }
    await page.screenshot({ path: 'artifacts/narrow-360-play.png' });

    // Победа достижима и на самом узком экране: панель итогов не обрезана.
    const level = await page.evaluate(() => window.__PISMO__!.level);
    for (let i = 0; i < level.letters.length; i++) {
      const l = level.letters[i];
      await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [l.x - 6, l.y - 40] as [number, number]);
      await expect.poll(async () => (await snap(page)).letters, { timeout: 5000 }).toBe(i + 1);
    }
    await page.evaluate(() => window.__PISMO__!.teleport(1082, 146));
    await expect(page.locator('#screen-win')).toBeVisible({ timeout: 5000 });
    const win = await expectStageFits(page, 360, 640);
    expect(win.panel).not.toBeNull();
    await page.screenshot({ path: 'artifacts/narrow-360-win.png' });

    // Поражение и экран паузы тоже должны помещаться.
    await page.locator('#btn-win-again').tap();
    await expect.poll(async () => (await snap(page)).state).toBe('playing');
    await page.locator('#btn-pause').tap();
    await expect(page.locator('#screen-pause')).toBeVisible();
    await expectStageFits(page, 360, 640);
    await page.locator('#btn-pause-menu').tap();
    await expect(page.locator('#screen-menu')).toBeVisible();
    await page.locator('#btn-start').tap();
    await expect.poll(async () => (await snap(page)).state).toBe('playing');
    await page.evaluate(() => window.__PISMO__!.setTimeLeft(0.05));
    await expect(page.locator('#screen-lose')).toBeVisible({ timeout: 5000 });
    await expectStageFits(page, 360, 640);

    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 9. prefers-reduced-motion
// ---------------------------------------------------------------------------

test.describe('prefers-reduced-motion: reduce', () => {
  test.use({ reducedMotion: 'reduce' });

  test('игра запускается, управляется и не сыпет ошибками без анимаций', async ({ page }) => {
    const errors = watch(page);
    await gotoMenu(page);
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    await startWithEnter(page);
    const before = await snap(page);
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(300);
    await page.keyboard.down('Space');
    await page.waitForTimeout(100);
    const air = await snap(page);
    await page.keyboard.up('Space');
    await page.keyboard.up('KeyD');
    expect(air.x).toBeGreaterThan(before.x + 10);
    expect(air.y).toBeLessThan(before.y - 6);
    await page.keyboard.press('Escape');
    await expect(page.locator('#screen-pause')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await snap(page)).state).toBe('playing');
    // Смерть в воде (обычно с тряской камеры) не должна ломать цикл при reduced-motion.
    await page.evaluate(() => window.__PISMO__!.teleport(240, 140));
    await expect.poll(async () => (await snap(page)).deaths, { timeout: 5000 }).toBe(1);
    expect((await snap(page)).state).toBe('playing');
    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 10. Кампания из трёх районов
// ---------------------------------------------------------------------------

test('кампания: выбор района, жест 67, «Дальше», финал и отдельные рекорды', async ({ page }) => {
  const errors = watch(page);
  await gotoMenu(page);
  const cards = page.locator('.level-card');
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#route-label')).toHaveText('Район 1 из 3 · Тихая слобода');

  await cards.nth(1).click();
  await expect(cards.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(cards.nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#route-label')).toHaveText('Район 2 из 3 · Крыши и голубятни');
  await page.locator('#btn-start').click();
  await expect.poll(async () => (await snap(page)).levelId).toBe('kryshi');
  expect((await snap(page)).state).toBe('playing');
  await expect(page.locator('#hud-time')).toHaveText('1:45');
  await expect(page.locator('#hud-letters')).toContainText('0 / 4');
  await expect(page).toHaveTitle('Крыши и голубятни — Письмо до восхода');

  const finish = async () => {
    const level = await page.evaluate(() => window.__PISMO__!.level);
    for (let i = 0; i < level.letters.length; i++) {
      const l = level.letters[i];
      await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [l.x - 6, l.y - 30] as [number, number]);
      await expect.poll(async () => (await snap(page)).letters, { timeout: 5000 }).toBe(i + 1);
    }
    const goal = level.goal;
    await page.evaluate(([x, y]) => window.__PISMO__!.teleport(x, y), [goal.x + 6, goal.y + 4] as [number, number]);
    await expect.poll(async () => (await snap(page)).state, { timeout: 5000 }).toBe('won');
    const s = await snap(page);
    expect(s.celebrating).toBe(true);
    expect(s.celebrationLeft).toBeGreaterThan(0);
    await expect(page.locator('#screen-win')).toBeHidden();
  };

  await finish();
  // Праздничный жест заканчивается сам, затем открывается карточка района.
  await expect.poll(async () => (await snap(page)).celebrating, { timeout: 6000 }).toBe(false);
  await expect(page.locator('#screen-win')).toBeVisible();
  await expect(page.locator('#win-eyebrow')).toHaveText('Район 2 из 3 пройден');
  await expect(page.locator('#win-title')).toHaveText('Письма доставлены');
  await expect(page.locator('#btn-win-next')).toBeFocused();
  await expect(page.locator('#btn-win-next')).toContainText('Площадь ворчунов');
  const saved = await page.evaluate(() => ({
    kryshi: localStorage.getItem('pismo.v2.best.kryshi'),
    vorchuny: localStorage.getItem('pismo.v2.best.vorchuny'),
    legacy: localStorage.getItem('pismo.v1.best'),
  }));
  expect(saved.kryshi).not.toBeNull();
  expect(saved.vorchuny).toBeNull();
  expect(saved.legacy).toBeNull();
  const kryshiBest = (await snap(page)).best;
  expect(kryshiBest).not.toBeNull();

  // Enter на основной кнопке ведёт в следующий район, а не повторяет текущий.
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await snap(page)).levelId).toBe('vorchuny');
  const third = await snap(page);
  expect(third.state).toBe('playing');
  expect(third.levelIndex).toBe(2);
  expect(third.best).toBeNull();
  await expect(page.locator('#hud-time')).toHaveText('1:50');
  await expect(page.locator('#hud-letters')).toContainText('0 / 3');
  await expect(page.locator('#route-label')).toHaveText('Район 3 из 3 · Площадь ворчунов');

  await finish();
  // Enter во время жеста только закрывает праздник и показывает финальную карточку.
  await page.keyboard.press('Enter');
  await expect(page.locator('#screen-win')).toBeVisible();
  await expect(page.locator('#win-eyebrow')).toHaveText('Кампания пройдена');
  await expect(page.locator('#win-title')).toHaveText('Три района позади');
  await expect(page.locator('#btn-win-next')).toBeHidden();
  await expect(page.locator('#btn-win-again')).toBeFocused();
  await expect(page.locator('#btn-win-again')).toContainText('Сыграть ещё раз');
  await expect.poll(async () => page.evaluate(() => localStorage.getItem('pismo.v2.best.vorchuny'))).not.toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('pismo.v2.best.kryshi'))).toBe(saved.kryshi);

  // Финальная кнопка начинает третий район заново, рекорды районов остаются на месте.
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await snap(page)).state).toBe('playing');
  const again = await snap(page);
  expect(again.levelId).toBe('vorchuny');
  expect(again.letters).toBe(0);
  expect(again.celebrating).toBe(false);
  expect(again.best).toBeCloseTo((await page.evaluate(() => Number(localStorage.getItem('pismo.v2.best.vorchuny'))))!, 2);
  expect(errors).toEqual([]);
});
