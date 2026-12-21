// Честный прогон уровня настоящими нажатиями клавиш (ручной QA-инструмент).
// Запуск: pnpm exec node scripts/qa-bot.mjs [--gif]
import { chromium } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const base = process.env.PISMO_URL ?? 'http://127.0.0.1:4173';
const wantGif = process.argv.includes('--gif');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// [от x, до x]: когда игрок на земле в этом окне, бот держит прыжок.
const TRIGGERS = [
  { from: 46, to: 56, hold: 340, note: 'прыжок с места на ящики, письмо 1' },
  { from: 203, to: 220, hold: 340, note: 'прыжок через воду 1' },
  { from: 368, to: 395, hold: 340, note: 'прыжок под тент, письмо 2' },
  { from: 521, to: 534, hold: 340, note: 'прыжок через воду 2' },
  { from: 676, to: 685, hold: 340, note: 'прыжок на каменный островок' },
  { from: 733, to: 748, hold: 340, note: 'прыжок с островка' },
  { from: 795, to: 822, hold: 340, note: 'прыжок на леса, письмо 3' },
];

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
await page.keyboard.press('Enter');
await page.waitForFunction(() => window.__PISMO__?.getState().state === 'playing');

let gifDir = null;
if (wantGif) {
  gifDir = 'artifacts/_gif-frames';
  rmSync(gifDir, { recursive: true, force: true });
  mkdirSync(gifDir, { recursive: true });
}
const frameBox = await page.locator('#frame').boundingBox();
let frameIndex = 0;
let lastShot = 0;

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

await press('KeyD', true);
let spaceUntil = 0;
let jumpCount = 0;
const log = [];
const t0 = Date.now();
let lastLog = 0;
let shotAt = 0;

while (Date.now() - t0 < 20000) {
  const s = await state();
  const now = Date.now();
  if (now >= spaceUntil) await press('Space', false);
  if (s.state !== 'playing') {
    log.push(`FINISH state=${s.state} elapsed=${s.elapsed.toFixed(2)} deaths=${s.deaths} letters=${s.letters} rank=${s.rank}`);
    break;
  }
  const inAir = !s.onGround;
  if (now >= spaceUntil && s.onGround) {
    const trig = TRIGGERS.find((t) => s.x >= t.from && s.x <= t.to);
    if (trig) {
      await press('Space', true);
      spaceUntil = now + trig.hold;
      jumpCount++;
      log.push(`JUMP #${jumpCount} x=${s.x.toFixed(1)} y=${s.y.toFixed(1)} "${trig.note}"`);
    }
  }
  if (now - lastLog > 250) {
    lastLog = now;
    log.push(`  t=${((now - t0) / 1000).toFixed(2)} x=${s.x.toFixed(1)} y=${s.y.toFixed(1)} vx=${s.vx.toFixed(0)} vy=${s.vy.toFixed(0)} ground=${s.onGround} letters=${s.letters} deaths=${s.deaths} cp=${s.checkpoint}`);
  }
  if (wantGif) {
    const nowShot = Date.now();
    if (nowShot - shotAt >= 95) {
      shotAt = nowShot;
      const path = `${gifDir}/f${String(frameIndex++).padStart(3, '0')}.jpg`;
      await page.screenshot({ path, type: 'jpeg', quality: 82, clip: frameBox });
    }
  }
  void inAir;
  await sleep(10);
}
await press('KeyD', false);
await press('Space', false);

const final = await state();
console.log(log.join('\n'));
console.log('FINAL', JSON.stringify({ state: final.state, elapsed: final.elapsed, deaths: final.deaths, letters: final.letters, rank: final.rank, best: final.best, frames: frameIndex }));
console.log('ERRORS', JSON.stringify(errors));
writeFileSync('artifacts/_bot-log.txt', log.join('\n') + '\n');
if (wantGif) writeFileSync('artifacts/_gif-meta.json', JSON.stringify({ frames: frameIndex, box: frameBox, fps: 10 }));
await sleep(600);
// Честный экран победы для витрины: именно этот снимок идёт в README и в конец GIF.
await page.screenshot({ path: 'artifacts/desktop-win.png' });
await browser.close();
