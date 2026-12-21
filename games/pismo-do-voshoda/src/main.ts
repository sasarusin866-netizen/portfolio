/**
 * «Письмо до восхода»: точка входа, DOM, ввод, цикл, звук и связь логики с рендером.
 * Логика уровня живёт в src/game/ и ничего не знает про DOM.
 */
import { DT, LEVEL, VIEW, createGame, formatClock, formatSeconds, getLocalStorage, readBest, readMuted, writeBest, writeMuted } from './game';
import type { GameEvent, InputFrame, Snapshot } from './game';
import { Renderer } from './render';
import { Sfx } from './audio';
import './style.css';

type Mode = 'loading' | 'menu' | 'playing' | 'paused' | 'won' | 'lost';

interface PismoTestHook {
  getState(): Snapshot & { state: Mode; best: number | null; muted: boolean };
  teleport(x: number, y: number): void;
  setTimeLeft(seconds: number): void;
  level: typeof LEVEL;
  start(): void;
  restart(): void;
  toMenu(): void;
  pause(): void;
  resume(): void;
}

declare global {
  interface Window {
    __PISMO__?: PismoTestHook;
  }
}

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Не найден элемент #${id}`);
  return el as T;
}

function isButton(el: Element | null): boolean {
  return el instanceof HTMLButtonElement || el instanceof HTMLElement && el.closest('button, a') !== null;
}

// ---------------------------------------------------------------------------
// Хранилище и состояние
// ---------------------------------------------------------------------------

const store = getLocalStorage(window);
let muted = readMuted(store);
let best: number | null = readBest(store);

const game = createGame(LEVEL, { best });
const sfx = new Sfx();
sfx.setMuted(muted);

const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const renderer = new Renderer({ reducedMotion: motionQuery.matches });
const applyMotionPreference = (): void => {
  renderer.reducedMotion = motionQuery.matches;
};
if (typeof motionQuery.addEventListener === 'function') motionQuery.addEventListener('change', applyMotionPreference);
else if (typeof motionQuery.addListener === 'function') motionQuery.addListener(applyMotionPreference);

// ---------------------------------------------------------------------------
// Элементы
// ---------------------------------------------------------------------------

const stage = $<HTMLDivElement>('stage');
const frameEl = $<HTMLDivElement>('frame');
const canvas = $<HTMLCanvasElement>('game');
const ctx2d = canvas.getContext('2d', { alpha: false });
if (!ctx2d) throw new Error('Canvas 2D недоступен');
const ctx: CanvasRenderingContext2D = ctx2d;

const hudTime = $<HTMLSpanElement>('hud-time');
const hudLetters = $<HTMLSpanElement>('hud-letters');
const btnSound = $<HTMLButtonElement>('btn-sound');
const btnPause = $<HTMLButtonElement>('btn-pause');
const toast = $<HTMLParagraphElement>('toast');

const btnStart = $<HTMLButtonElement>('btn-start');
const btnResume = $<HTMLButtonElement>('btn-resume');
const btnWinAgain = $<HTMLButtonElement>('btn-win-again');
const btnLoseAgain = $<HTMLButtonElement>('btn-lose-again');
const btnLeft = $<HTMLButtonElement>('btn-left');
const btnRight = $<HTMLButtonElement>('btn-right');
const btnJump = $<HTMLButtonElement>('btn-jump');

const winSummary = $<HTMLParagraphElement>('win-summary');
const winTime = $<HTMLElement>('win-time');
const winBest = $<HTMLElement>('win-best');
const winRank = $<HTMLElement>('win-rank');
const winRankTitle = $<HTMLElement>('win-rank-title');
const winRecord = $<HTMLElement>('win-record');
const loseSummary = $<HTMLParagraphElement>('lose-summary');
const pauseInfo = $<HTMLParagraphElement>('pause-info');

const overlayEls: HTMLElement[] = Array.from(document.querySelectorAll<HTMLElement>('.overlay[data-screen]'));
const touchButtons: HTMLButtonElement[] = [btnLeft, btnRight, btnJump];

// Сенсорное управление показываем только там, где есть касание или грубый указатель.
const touchCapable = (() => {
  try {
    return window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  } catch {
    return false;
  }
})();
document.body.classList.toggle('is-touch', touchCapable);

function primaryFor(mode: Mode): HTMLButtonElement | null {
  switch (mode) {
    case 'menu':
      return btnStart;
    case 'paused':
      return btnResume;
    case 'won':
      return btnWinAgain;
    case 'lost':
      return btnLoseAgain;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Режим экрана
// ---------------------------------------------------------------------------

let mode: Mode = 'loading';

function updateSoundButton(): void {
  btnSound.textContent = muted ? 'Звук: выкл' : 'Звук: вкл';
  btnSound.setAttribute('aria-pressed', muted ? 'true' : 'false');
  btnSound.setAttribute('aria-label', muted ? 'Звук выключен. Включить звук' : 'Звук включён. Выключить звук');
}

function setMode(next: Mode): void {
  mode = next;
  for (const el of overlayEls) {
    el.hidden = el.dataset.screen !== next;
  }
  const playing = next === 'playing';
  btnPause.disabled = !playing;
  for (const b of touchButtons) b.disabled = !playing;

  if (!playing) {
    clearHeld();
  }
  if (playing) {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
  } else {
    const primary = primaryFor(next);
    if (primary) primary.focus({ preventScroll: true });
  }
  updateSoundButton();
}

// ---------------------------------------------------------------------------
// Ввод
// ---------------------------------------------------------------------------

const held = new Set<string>();
const touchState = { left: false, right: false, jumpHeld: false };
let jumpQueued = false;
let touchJumpQueued = false;

const MOVE_LEFT = new Set(['KeyA', 'ArrowLeft']);
const MOVE_RIGHT = new Set(['KeyD', 'ArrowRight']);
const JUMP_KEYS = new Set(['Space', 'KeyW', 'ArrowUp']);

function clearHeld(): void {
  held.clear();
  jumpQueued = false;
  touchJumpQueued = false;
  touchState.left = false;
  touchState.right = false;
  touchState.jumpHeld = false;
  for (const b of touchButtons) b.classList.remove('is-down');
}

function readInput(jumpPressed: boolean): InputFrame {
  return {
    left: held.has('KeyA') || held.has('ArrowLeft') || touchState.left,
    right: held.has('KeyD') || held.has('ArrowRight') || touchState.right,
    jumpHeld: held.has('Space') || held.has('KeyW') || held.has('ArrowUp') || touchState.jumpHeld,
    jumpPressed,
  };
}

function toggleMute(): void {
  muted = !muted;
  sfx.setMuted(muted);
  writeMuted(store, muted);
  updateSoundButton();
  if (!muted) sfx.play('ui');
}

function activatePrimary(): void {
  const primary = primaryFor(mode);
  if (primary) primary.click();
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  sfx.unlock();
  const code = e.code;

  if (code === 'KeyM') {
    e.preventDefault();
    if (!e.repeat) toggleMute();
    return;
  }
  if (mode === 'loading') return;

  if (mode === 'playing') {
    if (MOVE_LEFT.has(code) || MOVE_RIGHT.has(code) || JUMP_KEYS.has(code)) {
      e.preventDefault();
      if (e.repeat) return;
      held.add(code);
      if (JUMP_KEYS.has(code)) jumpQueued = true;
      return;
    }
    if (code === 'Escape' || code === 'KeyP') {
      e.preventDefault();
      if (!e.repeat) pauseGame();
    }
    return;
  }

  if (code === 'Escape' || code === 'KeyP') {
    if (mode === 'paused') {
      e.preventDefault();
      if (!e.repeat) resumeGame();
    }
    return;
  }

  if (code === 'Enter' || code === 'NumpadEnter' || code === 'Space') {
    // Фокус стоит на основной кнопке, поэтому браузер сам пришлёт click.
    if (isButton(document.activeElement)) return;
    e.preventDefault();
    if (!e.repeat) activatePrimary();
  }
}

function onKeyUp(e: KeyboardEvent): void {
  held.delete(e.code);
}

function onWindowBlur(): void {
  // Зажатые клавиши не должны «залипнуть» после возврата.
  held.clear();
  touchState.left = false;
  touchState.right = false;
  touchState.jumpHeld = false;
  jumpQueued = false;
  touchJumpQueued = false;
  for (const b of touchButtons) b.classList.remove('is-down');
  if (mode === 'playing') pauseGame(true);
}

function onVisibilityChange(): void {
  if (document.hidden && mode === 'playing') pauseGame(true);
}

function bindHold(button: HTMLButtonElement, down: () => void, up: () => void): void {
  const release = (e: PointerEvent): void => {
    try {
      if (button.hasPointerCapture(e.pointerId)) button.releasePointerCapture(e.pointerId);
    } catch {
      /* захват уже снят */
    }
    button.classList.remove('is-down');
    up();
  };
  button.addEventListener('pointerdown', (e) => {
    if (mode !== 'playing') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    sfx.unlock();
    try {
      button.setPointerCapture(e.pointerId);
    } catch {
      /* не критично */
    }
    button.classList.add('is-down');
    down();
  });
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}

bindHold(btnLeft, () => (touchState.left = true), () => (touchState.left = false));
bindHold(btnRight, () => (touchState.right = true), () => (touchState.right = false));
bindHold(
  btnJump,
  () => {
    touchState.jumpHeld = true;
    touchJumpQueued = true;
  },
  () => (touchState.jumpHeld = false),
);

window.addEventListener('keydown', onKeyDown, { passive: false });
window.addEventListener('keyup', onKeyUp);
window.addEventListener('blur', onWindowBlur);
document.addEventListener('visibilitychange', onVisibilityChange);
document.addEventListener('pointerdown', () => sfx.unlock(), { passive: true });

// ---------------------------------------------------------------------------
// Кнопки
// ---------------------------------------------------------------------------

btnSound.addEventListener('click', () => {
  toggleMute();
});
btnPause.addEventListener('click', () => pauseGame());
btnStart.addEventListener('click', () => startGame());
btnResume.addEventListener('click', () => resumeGame());
btnWinAgain.addEventListener('click', () => startGame());
btnLoseAgain.addEventListener('click', () => startGame());
for (const id of ['btn-pause-restart', 'btn-win-menu', 'btn-lose-menu', 'btn-pause-menu']) {
  const el = document.getElementById(id);
  if (!el) continue;
  el.addEventListener('click', () => {
    if (id === 'btn-pause-restart') startGame();
    else enterMenu();
  });
}

// ---------------------------------------------------------------------------
// Переходы между экранами
// ---------------------------------------------------------------------------

function resetTransient(): void {
  acc = 0;
  last = performance.now();
  toastVisible = false;
  toast.classList.remove('is-visible');
  toast.textContent = '';
}

function startGame(): void {
  game.reset();
  game.best = best;
  renderer.resetCamera();
  clearHeld();
  sfx.unlock();
  resetTransient();
  setMode('playing');
  sfx.play('start');
  syncHud(true);
}

function enterMenu(): void {
  game.reset();
  game.best = best;
  renderer.resetCamera();
  sfx.resume();
  resetTransient();
  setMode('menu');
  syncHud(true);
}

function pauseGame(auto = false): void {
  if (mode !== 'playing') return;
  game.pause();
  sfx.suspend();
  pauseInfo.textContent = `Собрано писем: ${game.letters} из ${game.level.letters.length}. Осталось ${formatClock(game.timeLeft)}.`;
  resetTransient();
  setMode('paused');
  void auto;
}

function resumeGame(): void {
  if (mode !== 'paused') return;
  game.resume();
  sfx.resume();
  clearHeld();
  resetTransient();
  setMode('playing');
}

function onWin(): void {
  const rank = game.rank;
  const elapsed = game.elapsed;
  if (game.newBest) writeBest(store, Math.round(elapsed * 100) / 100);
  best = game.best;
  winSummary.textContent = `Уложились за ${formatSeconds(elapsed)}.`;
  winTime.textContent = formatSeconds(elapsed);
  winBest.textContent = formatSeconds(best ?? elapsed);
  winRank.textContent = rank ? rank.code : 'B';
  winRankTitle.textContent = rank ? rank.title : 'Успел до восхода';
  winRecord.hidden = !game.newBest;
  resetTransient();
  setMode('won');
}

function onLose(): void {
  loseSummary.textContent = `Собрано писем: ${game.letters} из ${game.level.letters.length}.`;
  resetTransient();
  setMode('lost');
}

// ---------------------------------------------------------------------------
// События логики → рендер и звук
// ---------------------------------------------------------------------------

function handleEvents(events: GameEvent[]): void {
  for (const e of events) {
    renderer.onEvent(e, game);
    switch (e.type) {
      case 'jump':
        sfx.play('jump');
        break;
      case 'land':
        sfx.play('land');
        break;
      case 'letter':
        sfx.play('letter');
        break;
      case 'checkpoint':
        sfx.play('checkpoint');
        break;
      case 'locked':
        sfx.play('locked');
        break;
      case 'splash':
        sfx.play('splash');
        break;
      case 'win':
        sfx.play('win');
        break;
      case 'lose':
        sfx.play('lose');
        break;
      default:
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------

let shownTime = '';
let shownLetters = '';
let toastVisible = false;

function syncHud(force = false): void {
  const t = formatClock(game.timeLeft);
  if (force || t !== shownTime) {
    shownTime = t;
    hudTime.textContent = t;
  }
  const l = `${game.letters} / ${game.level.letters.length}`;
  if (force || l !== shownLetters) {
    shownLetters = l;
    hudLetters.textContent = l;
  }
}

function syncToast(): void {
  const show = mode === 'playing' && game.hintTimer > 0;
  if (show === toastVisible) return;
  toastVisible = show;
  if (show) {
    toast.textContent = 'В ящике ещё не все письма. Соберите три.';
    toast.classList.add('is-visible');
  } else {
    toast.classList.remove('is-visible');
    toast.textContent = '';
  }
}

// ---------------------------------------------------------------------------
// Масштаб: кадр 16:9 вписывается в сцену, backing store кратен 384x216
// ---------------------------------------------------------------------------

let pixelScale = 1;

function fit(): void {
  const availW = stage.clientWidth;
  const availH = stage.clientHeight;
  if (availW <= 0 || availH <= 0) return;
  const unit = Math.min(availW / 16, availH / 9);
  const fw = Math.max(160, Math.floor(unit * 16));
  const fh = Math.max(90, Math.floor(unit * 9));
  frameEl.style.width = `${fw}px`;
  frameEl.style.height = `${fh}px`;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scale = Math.max(1, Math.min(6, Math.round((fw * dpr) / VIEW.w)));
  const bw = VIEW.w * scale;
  const bh = VIEW.h * scale;
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.imageSmoothingEnabled = false;
  pixelScale = scale;
}

if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => fit());
  ro.observe(stage);
}
window.addEventListener('resize', () => fit());
window.addEventListener('orientationchange', () => fit());
const dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
if (typeof dprQuery.addEventListener === 'function') dprQuery.addEventListener('change', () => fit());

// ---------------------------------------------------------------------------
// Цикл
// ---------------------------------------------------------------------------

let last = performance.now();
let acc = 0;
let raf = 0;

function tick(now: number): void {
  raf = requestAnimationFrame(tick);
  void raf;
  let dt = (now - last) / 1000;
  last = now;
  if (!Number.isFinite(dt) || dt < 0) dt = 0;
  if (dt > 0.05) dt = 0.05;

  if (mode === 'playing') {
    acc += dt;
    let pressed = jumpQueued || touchJumpQueued;
    let guard = 0;
    while (acc >= DT && guard < 8 && mode === 'playing') {
      guard++;
      const input = readInput(pressed);
      pressed = false;
      jumpQueued = false;
      touchJumpQueued = false;
      game.update(input);
      acc -= DT;
      const events = game.takeEvents();
      handleEvents(events);
      if (game.phase === 'won') {
        onWin();
        break;
      }
      if (game.phase === 'lost') {
        onLose();
        break;
      }
    }
    if (guard >= 8) acc = 0;
  } else {
    acc = 0;
  }

  const active = mode !== 'loading' && mode !== 'paused';
  renderer.render(ctx, game, active ? dt : 0, active);
  syncHud();
  syncToast();
}

// ---------------------------------------------------------------------------
// Тестовый хук: только в dev-сервере или с ?e2e=1
// ---------------------------------------------------------------------------

const hookAllowed = Boolean(import.meta.env.DEV) || new URLSearchParams(location.search).has('e2e');
if (hookAllowed) {
  window.__PISMO__ = {
    getState() {
      return { ...game.snapshot(), state: mode, best, muted };
    },
    teleport(x: number, y: number) {
      game.teleport(x, y);
    },
    setTimeLeft(seconds: number) {
      game.setTimeLeft(seconds);
    },
    level: LEVEL,
    start() {
      startGame();
    },
    restart() {
      startGame();
    },
    toMenu() {
      enterMenu();
    },
    pause() {
      pauseGame();
    },
    resume() {
      resumeGame();
    },
  };
}

// ---------------------------------------------------------------------------
// Старт
// ---------------------------------------------------------------------------

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot(): Promise<void> {
  updateSoundButton();
  fit();
  const started = performance.now();
  try {
    await Promise.race([document.fonts.ready, delay(1800)]);
  } catch {
    /* шрифты не критичны для запуска */
  }
  const waited = performance.now() - started;
  if (waited < 600) await delay(600 - waited);
  fit();
  enterMenu();
  last = performance.now();
  acc = 0;
  raf = requestAnimationFrame(tick);
}

void boot();

// Для отладки в консоли разработчика (не публичный API).
if (import.meta.env.DEV) {
  (window as unknown as { __PISMO_DEBUG__?: { pixelScale(): number } }).__PISMO_DEBUG__ = {
    pixelScale: () => pixelScale,
  };
}
