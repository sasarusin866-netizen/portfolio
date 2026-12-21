import type {
  CheckpointDef,
  EnemyView,
  GameEvent,
  HintKind,
  InputFrame,
  LevelDef,
  OneWay,
  Phase,
  RankInfo,
  Rect,
  Snapshot,
  Solid,
} from './types';

/** Фиксированный шаг симуляции, секунды. */
export const DT = 1 / 60;

/** Настройки движения. Вынесены, чтобы тесты и подсказки говорили об одном. */
export const PHYS = {
  runSpeed: 100,
  jumpVelocity: 310,
  gravity: 900,
  maxFall: 430,
  /** Минимальная скорость подъёма при отпущенной кнопке (переменная высота). */
  jumpCut: 125,
  coyoteTime: 0.09,
  jumpBuffer: 0.12,
  accelGround: 1200,
  accelAir: 800,
  frictionGround: 1400,
  frictionAir: 350,
} as const;

export interface GameOptions {
  best?: number | null;
  timeLimit?: number;
}

/** Звание по времени прохождения. */
export function rankFor(seconds: number): RankInfo {
  if (seconds <= 50) return { code: 'S', title: 'Мастер почты' };
  if (seconds <= 70) return { code: 'A', title: 'Быстрый почтальон' };
  return { code: 'B', title: 'Успел до восхода' };
}

function approach(value: number, target: number, delta: number): number {
  if (value < target) return Math.min(value + delta, target);
  if (value > target) return Math.max(value - delta, target);
  return target;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export interface PlayerState {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  onGround: boolean;
  facing: 1 | -1;
}

interface EnemyRuntime extends EnemyView {
  minX: number;
  maxX: number;
  speed: number;
  /** Сколько секунд ворчун ещё ошарашен и не двигается. */
  stun: number;
}

/**
 * Чистая логика уровня. Один экземпляр = одна смена.
 * Никаких обращений к DOM, случайности и реального времени: только update(input).
 */
export class PismoGame {
  readonly level: LevelDef;
  phase: Phase = 'playing';
  player: PlayerState;
  timeLimit: number;
  timeLeft: number;
  letters = 0;
  collected: boolean[];
  /** Индекс последнего взятого чекпоинта: 0 это старт. */
  checkpoint = 0;
  deaths = 0;
  best: number | null = null;
  newBest = false;
  rank: RankInfo | null = null;
  cheerTimer = 0;
  hintTimer = 0;
  hintKind: HintKind | null = null;
  guardTimer = 0;
  enemies: EnemyRuntime[] = [];
  steps = 0;

  private jumpBuffer = 0;
  private coyote = 0;
  private jumpCutArmed = false;
  private airTime = 0;
  private lockedCooldown = 0;
  private events: GameEvent[] = [];

  constructor(level: LevelDef, options: GameOptions = {}) {
    this.level = level;
    this.timeLimit = options.timeLimit ?? level.timeLimit;
    this.best = options.best ?? null;
    this.player = this.spawnPlayer();
    this.collected = level.letters.map(() => false);
    this.resetEnemies();
    this.timeLeft = this.timeLimit;
  }

  private resetEnemies(): void {
    this.enemies = (this.level.enemies ?? []).map((e) => ({
      id: e.id,
      x: e.x,
      y: e.y,
      w: e.w,
      h: e.h,
      dir: e.dir,
      carrying: null,
      stunned: false,
      minX: e.minX,
      maxX: e.maxX,
      speed: e.speed,
      stun: 0,
    }));
  }

  private spawnPlayer(): PlayerState {
    const { spawn, playerW, playerH } = this.level;
    return {
      x: spawn.x - playerW / 2,
      y: spawn.y - playerH,
      w: playerW,
      h: playerH,
      vx: 0,
      vy: 0,
      onGround: true,
      facing: 1,
    };
  }

  /** Новая смена. Лучшее время сохраняется. */
  reset(): void {
    this.phase = 'playing';
    this.player = this.spawnPlayer();
    this.timeLeft = this.timeLimit;
    this.letters = 0;
    this.collected = this.level.letters.map(() => false);
    this.checkpoint = 0;
    this.deaths = 0;
    this.newBest = false;
    this.rank = null;
    this.cheerTimer = 0;
    this.hintTimer = 0;
    this.hintKind = null;
    this.guardTimer = 0;
    this.jumpBuffer = 0;
    this.coyote = 0;
    this.jumpCutArmed = false;
    this.airTime = 0;
    this.lockedCooldown = 0;
    this.steps = 0;
    this.events = [];
    this.resetEnemies();
  }

  pause(): void {
    if (this.phase === 'playing') this.phase = 'paused';
  }

  resume(): void {
    if (this.phase === 'paused') this.phase = 'playing';
  }

  togglePause(): void {
    if (this.phase === 'playing') this.pause();
    else if (this.phase === 'paused') this.resume();
  }

  /** Забрать накопленные события. Массив очищается. */
  takeEvents(): GameEvent[] {
    if (this.events.length === 0) return [];
    const out = this.events;
    this.events = [];
    return out;
  }

  get elapsed(): number {
    return this.timeLimit - this.timeLeft;
  }

  get checkpointPoint(): CheckpointDef {
    return this.checkpoint === 0 ? this.level.spawn : this.level.checkpoints[this.checkpoint - 1];
  }

  /** Один фиксированный шаг. Вне фазы playing ничего не меняет. */
  update(input: InputFrame): void {
    if (this.phase !== 'playing') return;

    // 1. Часы. Если время вышло, ход не делается.
    this.timeLeft -= DT;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.finishLose();
      return;
    }

    this.steps += 1;
    this.cheerTimer = Math.max(0, this.cheerTimer - DT);
    this.hintTimer = Math.max(0, this.hintTimer - DT);
    if (this.hintTimer === 0) this.hintKind = null;
    this.lockedCooldown = Math.max(0, this.lockedCooldown - DT);
    this.guardTimer = Math.max(0, this.guardTimer - DT);
    this.updateEnemies();

    const p = this.player;
    const wasOnGround = p.onGround;
    this.airTime = wasOnGround ? 0 : this.airTime + DT;

    // 2. Горизонтальное движение.
    const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (dir !== 0) {
      p.facing = dir as 1 | -1;
      const accel = wasOnGround ? PHYS.accelGround : PHYS.accelAir;
      p.vx = approach(p.vx, dir * PHYS.runSpeed, accel * DT);
    } else {
      const friction = wasOnGround ? PHYS.frictionGround : PHYS.frictionAir;
      p.vx = approach(p.vx, 0, friction * DT);
    }

    // 3. Прыжок: буфер нажатия и coyote time.
    if (input.jumpPressed) this.jumpBuffer = PHYS.jumpBuffer;
    if (wasOnGround) this.coyote = PHYS.coyoteTime;
    else this.coyote = Math.max(0, this.coyote - DT);

    if (this.jumpBuffer > 0 && this.coyote > 0) {
      p.vy = -PHYS.jumpVelocity;
      p.onGround = false;
      this.coyote = 0;
      this.jumpBuffer = 0;
      this.jumpCutArmed = true;
    } else {
      this.jumpBuffer = Math.max(0, this.jumpBuffer - DT);
    }

    // 4. Переменная высота: отпустил кнопку на подъёме, и подъём укоротился.
    if (this.jumpCutArmed && !input.jumpHeld && p.vy < -PHYS.jumpCut) {
      p.vy = -PHYS.jumpCut;
      this.jumpCutArmed = false;
    }
    if (p.vy >= 0) this.jumpCutArmed = false;

    // 5. Гравитация.
    p.vy = Math.min(p.vy + PHYS.gravity * DT, PHYS.maxFall);

    // 6. Движение по X и разрешение столкновений со сплошными блоками.
    p.x += p.vx * DT;
    p.x = Math.max(0, Math.min(this.level.width - p.w, p.x));
    for (const s of this.level.solids) {
      if (!overlaps(p, s)) continue;
      if (p.vx > 0) p.x = s.x - p.w;
      else if (p.vx < 0) p.x = s.x + s.w;
      p.vx = 0;
    }

    // 7. Движение по Y.
    const prevBottom = p.y + p.h;
    p.y += p.vy * DT;
    p.onGround = false;

    // Сплошные блоки: стоим, бьёмся головой.
    for (const s of this.level.solids) {
      if (!overlaps(p, s)) continue;
      if (p.vy >= 0) {
        p.y = s.y - p.h;
        p.vy = 0;
        p.onGround = true;
      } else {
        p.y = s.y + s.h;
        p.vy = 0;
      }
    }

    // Односторонние платформы: на них можно запрыгнуть снизу и встать сверху.
    if (p.vy >= 0) {
      let bestTop = Infinity;
      for (const ow of this.level.oneWays) {
        if (this.landsOn(p, ow, prevBottom)) {
          if (ow.y < bestTop) bestTop = ow.y;
        }
      }
      if (bestTop !== Infinity && p.y + p.h >= bestTop) {
        p.y = bestTop - p.h;
        p.vy = 0;
        p.onGround = true;
      }
    }

    if (!wasOnGround && p.onGround && this.airTime > 0.08) {
      this.events.push({ type: 'land' });
    }

    // 8. Чекпоинты.
    for (let i = this.checkpoint; i < this.level.checkpoints.length; i++) {
      const cp = this.level.checkpoints[i];
      const zone: Rect = { x: cp.x - 10, y: cp.y - 34, w: 26, h: 34 };
      if (overlaps(p, zone)) {
        this.checkpoint = i + 1;
        this.events.push({ type: 'checkpoint', index: i + 1 });
      }
    }

    // 9. Письма.
    for (let i = 0; i < this.level.letters.length; i++) {
      if (this.collected[i]) continue;
      const l = this.level.letters[i];
      const box: Rect = { x: l.x - 6, y: l.y - 6, w: 12, h: 12 };
      if (overlaps(p, box)) {
        this.collected[i] = true;
        this.letters += 1;
        this.cheerTimer = 0.34;
        this.events.push({ type: 'letter', index: i });
      }
    }

    // 10. Финишный ящик.
    if (overlaps(p, this.level.goal)) {
    if (this.letters === this.level.letters.length) {
        this.finishWin();
        return;
      }
      if (this.lockedCooldown <= 0) {
        this.lockedCooldown = 1.4;
        this.hintTimer = 2.2;
        this.hintKind = 'locked';
        this.events.push({ type: 'locked' });
      }
    }

    // 10.5. Зелёные ворчуны: касание отбирает последнее собранное письмо.
    this.touchEnemies();

    // 11. Вода и падение за пределы уровня.
    if (p.y > this.level.deathY || p.y > this.level.height + 40) {
      this.respawnAtCheckpoint();
    }
  }

  private updateEnemies(): void {
    for (const e of this.enemies) {
      if (e.stun > 0) {
        e.stun = Math.max(0, e.stun - DT);
        e.stunned = e.stun > 0;
        continue;
      }
      const speed = e.speed * (e.carrying !== null ? 1.3 : 1);
      e.x += e.dir * speed * DT;
      if (e.x <= e.minX) {
        e.x = e.minX;
        e.dir = 1;
      } else if (e.x + e.w >= e.maxX) {
        e.x = e.maxX - e.w;
        e.dir = -1;
      }
    }
  }

  private touchEnemies(): void {
    if (this.enemies.length === 0) return;
    const p = this.player;
    for (const e of this.enemies) {
      if (this.guardTimer > 0 || !overlaps(p, e)) continue;
      // Ворчун отскакивает от героя в противоположную сторону.
      const away: 1 | -1 = e.x + e.w / 2 >= p.x + p.w / 2 ? 1 : -1;
      const ex = e.x + e.w / 2;
      const ey = e.y + e.h / 2;
      if (e.carrying !== null) {
        const index = e.carrying;
        e.carrying = null;
        e.stun = 0.9;
        e.stunned = true;
        this.collected[index] = true;
        this.letters += 1;
        this.guardTimer = 0.8;
        this.cheerTimer = 0.28;
        p.vx = -away * 90;
        p.vy = -150;
        p.onGround = false;
        this.hintTimer = 1.5;
        this.hintKind = 'recover';
        this.events.push({ type: 'recover', index, enemy: e.id, x: ex, y: ey });
        continue;
      }
      if (e.stunned) continue;
      let index = -1;
      for (let i = this.collected.length - 1; i >= 0; i--) {
        if (this.collected[i]) {
          index = i;
          break;
        }
      }
      p.vx = -away * 125;
      p.vy = -175;
      p.onGround = false;
      this.guardTimer = 1.05;
      this.hintTimer = 2.0;
      if (index >= 0) {
        this.collected[index] = false;
        this.letters -= 1;
        e.carrying = index;
        e.dir = away;
        this.hintKind = 'theft';
        this.events.push({ type: 'theft', index, enemy: e.id, x: ex, y: ey });
      } else {
        e.stun = 0.25;
        e.stunned = true;
        this.hintKind = 'bump';
        this.events.push({ type: 'bump', enemy: e.id, x: ex, y: ey });
      }
    }
  }

  private landsOn(p: PlayerState, platform: OneWay, prevBottom: number): boolean {
    const overlapX = p.x + p.w > platform.x && p.x < platform.x + platform.w;
    if (!overlapX) return false;
    return prevBottom <= platform.y + 0.01 && p.y + p.h >= platform.y;
  }

  private respawnAtCheckpoint(): void {
    const cp = this.checkpointPoint;
    const p = this.player;
    // Всплеск рисуется там, где игрок вошёл в воду, а не там, где он оказался.
    this.events.push({ type: 'splash', x: p.x + p.w / 2, y: Math.min(p.y + p.h, this.level.deathY + 20) });
    p.x = cp.x - p.w / 2;
    p.y = cp.y - p.h;
    p.vx = 0;
    p.vy = 0;
    p.onGround = true;
    p.facing = 1;
    this.jumpBuffer = 0;
    this.coyote = 0;
    this.jumpCutArmed = false;
    this.airTime = 0;
    this.cheerTimer = 0;
    this.deaths += 1;
    this.events.push({ type: 'respawn' });
  }

  private finishWin(): void {
    this.phase = 'won';
    const time = Math.round((this.timeLimit - this.timeLeft) * 100) / 100;
    this.timeLeft = Math.max(0, this.timeLimit - time);
    this.newBest = this.best === null || time < this.best;
    if (this.best === null || time < this.best) this.best = time;
    this.rank = rankFor(time);
    this.events.push({ type: 'win', time, rank: this.rank, newBest: this.newBest });
  }

  private finishLose(): void {
    this.phase = 'lost';
    this.rank = null;
    this.events.push({ type: 'lose' });
  }

  /** Только для тестового хука: перенести игрока, не меняя правил. */
  teleport(x: number, y: number): void {
    const p = this.player;
    p.x = x;
    p.y = y;
    p.vx = 0;
    p.vy = 0;
    p.onGround = false;
    this.jumpBuffer = 0;
    this.coyote = 0;
    this.airTime = 0;
  }

  /** Только для тестового хука: подкрутить часы. */
  setTimeLeft(seconds: number): void {
    this.timeLeft = Math.max(0, Math.min(this.timeLimit, seconds));
  }

  snapshot(): Snapshot {
    const p = this.player;
    return {
      phase: this.phase,
      x: p.x,
      y: p.y,
      vx: p.vx,
      vy: p.vy,
      onGround: p.onGround,
      facing: p.facing,
      letters: this.letters,
      totalLetters: this.level.letters.length,
      collected: [...this.collected],
      timeLeft: this.timeLeft,
      timeLimit: this.timeLimit,
      elapsed: this.timeLimit - this.timeLeft,
      checkpoint: this.checkpoint,
      deaths: this.deaths,
      best: this.best,
      newBest: this.newBest,
      rank: this.rank ? this.rank.code : null,
      cheerTimer: this.cheerTimer,
      hintTimer: this.hintTimer,
      hintKind: this.hintKind,
      guardTimer: this.guardTimer,
      enemies: this.enemies.map((e) => ({
        id: e.id,
        x: e.x,
        y: e.y,
        w: e.w,
        h: e.h,
        dir: e.dir,
        carrying: e.carrying,
        stunned: e.stun > 0,
      })),
      steps: this.steps,
    };
  }
}

/** Удобный конструктор для тестов и приложения. */
export function createGame(level: LevelDef, options?: GameOptions): PismoGame {
  return new PismoGame(level, options);
}

/** Список сплошных блоков для отрисовки (пригодится рендеру). */
export type { Solid };
