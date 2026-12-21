// Честный прогон кампании настоящими нажатиями клавиш (ручной QA-инструмент).
// Бот только читает состояние через тестовый хук, а управляет клавишами D/A/Space и Enter.
// Запуск: pnpm exec node scripts/qa-bot.mjs [--gif] (нужен запущенный pnpm preview).
import { chromium } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const base = process.env.PISMO_URL ?? 'http://127.0.0.1:4173';
const wantGif = process.argv.includes('--gif');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// L1: [от x, до x], когда герой на земле в этом окне, бот нажимает и держит прыжок до приземления.
const STREET_JUMPS = [
  { from: 46, to: 56, note: 'прыжок с места на ящики, письмо 1' },
  { from: 203, to: 220, note: 'прыжок через воду 1' },
  { from: 368, to: 395, note: 'прыжок под тент, письмо 2' },
  { from: 521, to: 534, note: 'прыжок через воду 2' },
  { from: 676, to: 685, note: 'прыжок на каменный островок' },
  { from: 733, to: 748, note: 'прыжок с островка' },
  { from: 795, to: 822, note: 'прыжок на леса, письмо 3' },
];

// L2: те же пороги, что в tests/campaign.test.ts. Прыжки идут строго по порядку.
const ROOF_JUMPS = [136, 296, 438, 522, 686, 828, 932, 1020, 1138, 1258];

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base + '/?e2e=1');
await page.locator('#screen-menu').waitFor({ state: 'visible', timeout: 15000 });

let gifDir = null;
if (wantGif) {
  gifDir = 'artifacts/_gif-frames';
  rmSync(gifDir, { recursive: true, force: true });
  mkdirSync(gifDir, { recursive: true });
}
const frameBox = await page.locator('#frame').boundingBox();
let frameIndex = 0;
let shotAt = 0;
async function capture(force = false) {
  if (!wantGif || !gifDir) return;
  const nowShot = Date.now();
  if (!force && nowShot - shotAt < 130) return;
  shotAt = nowShot;
  const path = `${gifDir}/f${String(frameIndex++).padStart(4, '0')}.jpg`;
  await page.screenshot({ path, type: 'jpeg', quality: 80, clip: frameBox });
}

const state = () => page.evaluate(() => window.__PISMO__.getState());
const keyDown = new Set();
const press = async (code, down) => {
  if (down && !keyDown.has(code)) {
    keyDown.add(code);
    await page.keyboard.down(code);
  } else if (!down && keyDown.has(code)) {
    keyDown.delete(code);
    await page.keyboard.up(code);
  }
};
const releaseAll = async () => {
  for (const code of [...keyDown]) await press(code, false);
};

const log = [];
const started = Date.now();
let lastLog = 0;
const say = (text) => log.push(`${((Date.now() - started) / 1000).toFixed(2).padStart(6)} ${text}`);

async function waitFor(fn, arg = null, timeout = 8000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await page.evaluate(fn, arg)) return true;
    await sleep(20);
  }
  return false;
}

// Общий для всех районов контроллер прыжка: Space нажат до приземления, затем отпущен.
let jumpActive = false;
let sawAir = false;
let readyAt = 0;
let jumpCount = 0;
async function beginJump(s, note) {
  await press('Space', true);
  jumpActive = true;
  sawAir = false;
  jumpCount++;
  say(`JUMP #${jumpCount} L${levelIndex + 1} x=${s.x.toFixed(1)} y=${s.y.toFixed(1)} "${note}"`);
}
async function settleJump(s, now) {
  if (!jumpActive) return;
  if (!s.onGround) sawAir = true;
  else if (sawAir) {
    await press('Space', false);
    jumpActive = false;
    sawAir = false;
    readyAt = now + 35;
  }
}
async function drive(left, right) {
  await press('KeyA', left);
  await press('KeyD', right);
}

let levelIndex = -1;
let nextRoofJump = 0;
let leftAwning = false;

function triggerStreet(s, now) {
  if (!s.onGround || jumpActive || now < readyAt) return null;
  return STREET_JUMPS.find((t) => s.x >= t.from && s.x <= t.to) ?? null;
}
function triggerRoof(s, now) {
  if (!s.onGround || jumpActive || now < readyAt) return null;
  if (nextRoofJump < ROOF_JUMPS.length && s.x >= ROOF_JUMPS[nextRoofJump]) {
    return { note: `крыша, порог x=${ROOF_JUMPS[nextRoofJump]}` };
  }
  return null;
}
function triggerSquare(s, now) {
  if (!s.onGround || jumpActive || now < readyAt) return null;
  if (s.enemies.some((e) => e.carrying !== null)) return null;
  const y = s.y;
  if (y === 154 && s.x >= 74 && s.x < 100 && !s.collected[0]) return { note: 'навес с письмом 1' };
  if (y === 130 && s.collected[0] && !leftAwning && s.enemies[0].x <= 170) {
    leftAwning = true;
    return { note: 'спрыгнуть с навеса 1 вправо' };
  }
  if (y === 154 && s.x >= 258 && s.x < 280 && s.checkpoint === 0) return { note: 'провал 1' };
  if (!s.collected[1] && y === 154 && s.x >= 448 && s.x < 486) return { note: 'навес с письмом 2' };
  if (y === 154 && s.x >= 640 && s.x < 656 && s.checkpoint >= 1) return { note: 'провал 2' };
  if (!s.collected[2] && y === 154 && s.x >= 830 && s.x < 870) return { note: 'навес с письмом 3' };
  if (y === 154 && s.x >= 986 && s.x < 1000 && s.checkpoint === 3) return { note: 'провал 3' };
  for (const e of s.enemies) {
    if (s.y + 22 > e.y + 4 && e.x + e.w > s.x && e.x - (s.x + 12) < 30) {
      return { note: `ворчун ${e.id} на пути` };
    }
  }
  return null;
}

async function playLevel(index, prevDeaths = 0, prevElapsed = 0) {
  levelIndex = index;
  await releaseAll();
  jumpActive = false;
  sawAir = false;
  readyAt = 0;
  nextRoofJump = 0;
  leftAwning = false;
  const cfg = await page.evaluate(() => ({ limit: window.__PISMO__.level.timeLimit, w: window.__PISMO__.level.playerW, h: window.__PISMO__.level.playerH }));
  const deadline = Date.now() + cfg.limit * 1000 + 5000;
  let wasCarrier = false;
  let lastDeath = prevDeaths;
  let lastElapsedCheck = Date.now();
  let levelStart = Date.now();
  say(`LEVEL ${index + 1} START limit=${cfg.limit} player=${cfg.w}x${cfg.h}`);
  while (Date.now() < deadline) {
    const s = await state();
    const now = Date.now();
    if (s.state !== 'playing') {
      await releaseAll();
      say(`LEVEL ${index + 1} FINISH state=${s.state} elapsed=${s.elapsed.toFixed(2)} deaths=${s.deaths} letters=${s.letters} rank=${s.rank}`);
      return s;
    }
    if (s.deaths !== lastDeath) {
      lastDeath = s.deaths;
      say(`LEVEL ${index + 1} DEATH #${s.deaths} x=${s.x.toFixed(1)} y=${s.y.toFixed(1)}`);
    }
    await settleJump(s, now);

    if (index === 2) {
      const carrier = s.enemies.find((e) => e.carrying !== null);
      if (carrier) {
        if (!wasCarrier) say(`CHASE carrier=${carrier.id} letter=${carrier.carrying} x=${carrier.x.toFixed(1)} player=${s.x.toFixed(1)}`);
        wasCarrier = true;
        const pc = s.x + cfg.w / 2;
        const ec = carrier.x + carrier.w / 2;
        await drive(ec < pc, ec > pc);
      } else {
        if (wasCarrier) say(`RECOVERED letters=${s.letters} x=${s.x.toFixed(1)}`);
        wasCarrier = false;
        await drive(false, true);
      }
    } else {
      await drive(false, true);
    }

    const trig = index === 0 ? triggerStreet(s, now) : index === 1 ? triggerRoof(s, now) : triggerSquare(s, now);
    if (trig) {
      if (index === 1) nextRoofJump++;
      await beginJump(s, trig.note);
    }

    if (now - lastLog > 500) {
      lastLog = now;
      say(`  t=${((now - levelStart) / 1000).toFixed(1)} x=${s.x.toFixed(1)} y=${s.y.toFixed(1)} ground=${s.onGround} letters=${s.letters} cp=${s.checkpoint} deaths=${s.deaths}`);
    }
    if (now - lastElapsedCheck > 1000) {
      lastElapsedCheck = now;
      void prevElapsed;
    }
    await capture();
    await sleep(7);
  }
  await releaseAll();
  say(`LEVEL ${index + 1} TIMEOUT`);
  return await state();
}

async function waitCelebration(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await capture();
    await sleep(25);
  }
}

await page.keyboard.press('Enter');
if (!(await waitFor(() => window.__PISMO__?.getState().state === 'playing'))) throw new Error('Кампания не стартовала');
let result;
for (let i = 0; i < 3; i++) {
  const previous = i === 0 ? { deaths: 0 } : result;
  result = await playLevel(i, previous.deaths);
  if (result.state !== 'won' || result.levelIndex !== i || result.deaths !== 0 || result.letters !== result.totalLetters) {
    writeFileSync('artifacts/_bot-log.txt', log.join('\n') + '\n');
    console.error(log.join('\n'));
    console.error('FAILED', JSON.stringify({ state: result.state, levelIndex: result.levelIndex, elapsed: result.elapsed, deaths: result.deaths, letters: result.letters, total: result.totalLetters, errors }));
    await browser.close();
    process.exit(1);
  }
  say(`WIN L${i + 1} ${result.elapsed.toFixed(2)}s letters=${result.letters}/${result.totalLetters} rank=${result.rank}`);
  await waitCelebration(900);
  if (i === 2) await page.screenshot({ path: 'artifacts/desktop-67.png' });
  await page.keyboard.press('Enter');
  if (!(await waitFor(() => { const s = window.__PISMO__.getState(); return s.state === 'won' && !s.celebrating; }))) throw new Error('Экран победы не открылся');
  await page.locator('#screen-win').waitFor({ state: 'visible' });
  await sleep(180);
  await capture(true);
  if (i < 2) {
    const expected = i + 1;
    await page.keyboard.press('Enter');
    if (!(await waitFor((idx) => { const s = window.__PISMO__.getState(); return s.state === 'playing' && s.levelIndex === idx && !s.celebrating; }, expected))) throw new Error(`Не начался район ${expected + 1}`);
    await sleep(100);
  } else {
    await page.screenshot({ path: 'artifacts/desktop-win.png' });
  }
}

say(`CAMPAIGN COMPLETE jumps=${jumpCount} frames=${frameIndex}`);
console.log(log.join('\n'));
console.log('FINAL', JSON.stringify({ state: result.state, levelIndex: result.levelIndex, elapsed: result.elapsed, deaths: result.deaths, letters: result.letters, rank: result.rank, best: result.best, frames: frameIndex }));
console.log('ERRORS', JSON.stringify(errors));
writeFileSync('artifacts/_bot-log.txt', log.join('\n') + '\n');
if (wantGif) writeFileSync('artifacts/_gif-meta.json', JSON.stringify({ frames: frameIndex, box: frameBox, fps: 7.7 }));
await browser.close();
if (errors.length) process.exit(1);
