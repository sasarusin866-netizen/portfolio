import { describe, expect, it } from 'vitest';
import { DT, LEVEL, PHYS, PismoGame, createGame, rankFor } from '../src/game';
import type { GameEvent, InputFrame, LevelDef, Snapshot } from '../src/game';

const idle: InputFrame = { left: false, right: false, jumpHeld: false, jumpPressed: false };
const walkRight: InputFrame = { left: false, right: true, jumpHeld: false, jumpPressed: false };

function step(game: PismoGame, frames: number, input: InputFrame | ((i: number) => InputFrame) = idle): void {
  for (let i = 0; i < frames; i++) {
    game.update(typeof input === 'function' ? input(i) : input);
  }
}

function jumpHold(frames: number): InputFrame[] {
  return Array.from({ length: frames }, (_, i) => ({
    left: false,
    right: false,
    jumpHeld: true,
    jumpPressed: i === 0,
  }));
}

/** Взять письмо телепортом НАД ним и дать упасть: сбор идёт обычной логикой. */
function grabLetter(game: PismoGame, index: number): void {
  const l = LEVEL.letters[index];
  game.teleport(l.x - 6, l.y - 40);
  step(game, 50);
}

function collectAll(game: PismoGame): void {
  for (let i = 0; i < LEVEL.letters.length; i++) grabLetter(game, i);
}

function goToGoal(game: PismoGame): void {
  game.teleport(LEVEL.goal.x + 8, LEVEL.goal.y + 4);
  step(game, 1);
}

describe('Письмо до восхода: старт и физика', () => {
  it('старт: игрок стоит на земле, 90 секунд, письма не собраны', () => {
    const g = createGame(LEVEL);
    const s = g.snapshot();
    expect(s.phase).toBe('playing');
    expect(s.x).toBe(LEVEL.spawn.x - LEVEL.playerW / 2);
    expect(s.y).toBe(LEVEL.spawn.y - LEVEL.playerH);
    expect(s.onGround).toBe(true);
    expect(s.timeLeft).toBe(90);
    expect(s.letters).toBe(0);
    expect(s.totalLetters).toBe(3);
    expect(s.collected).toEqual([false, false, false]);
    expect(s.checkpoint).toBe(0);
    expect(s.deaths).toBe(0);
    expect(s.best).toBeNull();
  });

  it('уровень: три письма, три чекпоинта, ширина ровно три экрана', () => {
    expect(LEVEL.width).toBe(384 * 3);
    expect(LEVEL.height).toBe(216);
    expect(LEVEL.letters).toHaveLength(3);
    expect(LEVEL.checkpoints).toHaveLength(3);
    expect(LEVEL.water.length).toBeGreaterThanOrEqual(3);
    expect(LEVEL.spawn.y).toBe(176);
  });

  it('гравитация: скорость растёт на g*dt каждый шаг', () => {
    const g = createGame(LEVEL);
    g.teleport(500, 10);
    g.update(idle);
    expect(g.player.vy).toBeCloseTo(PHYS.gravity * DT, 6);
    g.update(idle);
    expect(g.player.vy).toBeCloseTo(PHYS.gravity * DT * 2, 6);
  });

  it('гравитация: скорость падения ограничена maxFall', () => {
    const g = createGame(LEVEL);
    g.teleport(500, -3000);
    step(g, 80);
    expect(g.player.vy).toBe(PHYS.maxFall);
  });

  it('прыжок: полный подъём около 53 px, затем приземление', () => {
    const g = createGame(LEVEL);
    step(g, 1, { ...idle, jumpHeld: true, jumpPressed: true });
    expect(g.player.vy).toBeLessThan(-290);
    let minY = g.player.y;
    for (let i = 0; i < 120; i++) {
      g.update({ ...idle, jumpHeld: true });
      minY = Math.min(minY, g.player.y);
      if (i > 5 && g.player.onGround) break;
    }
    const height = LEVEL.spawn.y - LEVEL.playerH - minY;
    expect(height).toBeGreaterThan(46);
    expect(height).toBeLessThan(58);
    expect(g.player.onGround).toBe(true);
    expect(g.player.y).toBe(LEVEL.spawn.y - LEVEL.playerH);
  });

  it('переменная высота: короткое нажатие заметно ниже полного', () => {
    const g = createGame(LEVEL);
    step(g, 1, { ...idle, jumpHeld: true, jumpPressed: true });
    let minY = g.player.y;
    for (let i = 0; i < 90; i++) {
      g.update(idle);
      minY = Math.min(minY, g.player.y);
      if (i > 2 && g.player.onGround) break;
    }
    const shortHeight = LEVEL.spawn.y - LEVEL.playerH - minY;
    expect(shortHeight).toBeGreaterThan(3);
    expect(shortHeight).toBeLessThan(32);
    expect(g.player.onGround).toBe(true);
  });

  it('в воздухе второго прыжка нет', () => {
    const g = createGame(LEVEL);
    step(g, 1, { ...idle, jumpHeld: true, jumpPressed: true });
    let minVyAfterApex = 0;
    let passedApex = false;
    for (let i = 0; i < 80; i++) {
      const pressed = i % 8 === 0;
      g.update({ ...idle, jumpHeld: true, jumpPressed: pressed });
      if (g.player.vy >= 0) passedApex = true;
      if (passedApex) minVyAfterApex = Math.min(minVyAfterApex, g.player.vy);
      if (passedApex && g.player.onGround) break;
    }
    expect(minVyAfterApex).toBeGreaterThanOrEqual(-1);
  });

  it('coyote time: прыжок сразу после схода с края ящика', () => {
    const g = createGame(LEVEL);
    g.teleport(128, 130);
    step(g, 3);
    expect(g.player.onGround).toBe(true);
    expect(g.player.y).toBe(130);
    // Идём вправо до момента, когда опора пропала.
    let leftGroundAt = -1;
    for (let i = 0; i < 30; i++) {
      g.update(walkRight);
      if (!g.player.onGround) {
        leftGroundAt = i;
        break;
      }
    }
    expect(leftGroundAt).toBeGreaterThanOrEqual(0);
    // В пределах пары кадров после схода прыжок ещё доступен.
    g.update(walkRight);
    g.update({ ...walkRight, jumpHeld: true, jumpPressed: true });
    expect(g.player.vy).toBeLessThan(-200);
  });

  it('coyote time истекает: через 0.2 с после схода прыжок не срабатывает', () => {
    const g = createGame(LEVEL);
    g.teleport(128, 130);
    step(g, 3);
    for (let i = 0; i < 30; i++) {
      g.update(walkRight);
      if (!g.player.onGround) break;
    }
    step(g, 12, walkRight);
    g.update({ ...walkRight, jumpHeld: true, jumpPressed: true });
    expect(g.player.vy).toBeGreaterThanOrEqual(0);
  });

  it('jump buffer: нажатие перед приземлением срабатывает после касания земли', () => {
    const g = createGame(LEVEL);
    g.teleport(48, 20);
    let pressed = false;
    for (let i = 0; i < 120; i++) {
      if (!pressed && g.player.y + g.player.h > LEVEL.spawn.y - 10) {
        g.update({ ...idle, jumpHeld: true, jumpPressed: true });
        pressed = true;
      } else {
        g.update({ ...idle, jumpHeld: true });
      }
      if (pressed && g.player.vy < -200) break;
    }
    expect(pressed).toBe(true);
    expect(g.player.vy).toBeLessThan(-200);
  });

  it('jump buffer истекает: нажатие за 0.4 с до земли не даёт прыжка', () => {
    const g = createGame(LEVEL);
    g.teleport(48, 60);
    g.update({ ...idle, jumpHeld: true, jumpPressed: true });
    let landed = false;
    let minVyAfterLanding = 0;
    for (let i = 0; i < 100; i++) {
      g.update({ ...idle, jumpHeld: true });
      if (g.player.onGround) landed = true;
      if (landed && g.player.vy < minVyAfterLanding) minVyAfterLanding = g.player.vy;
    }
    expect(landed).toBe(true);
    expect(minVyAfterLanding).toBeGreaterThanOrEqual(-1);
  });

  it('коллизия с платформой: падение сверху на ящик останавливает игрока', () => {
    const g = createGame(LEVEL);
    g.teleport(110, 90);
    step(g, 80);
    expect(g.player.onGround).toBe(true);
    expect(g.player.y).toBe(130);
    expect(g.player.vy).toBe(0);
  });

  it('коллизия: удар головой о твёрдый блок сверху', () => {
    const level: LevelDef = {
      ...LEVEL,
      solids: [...LEVEL.solids, { x: 420, y: 96, w: 40, h: 10, kind: 'crate' }],
    };
    const g = createGame(level);
    g.teleport(430, 154);
    step(g, 2);
    let minY = g.player.y;
    const inputs = jumpHold(60);
    for (const input of inputs) {
      g.update(input);
      minY = Math.min(minY, g.player.y);
    }
    // Под блоком y = 96 + 10 = 106, значит макушка (y) не поднимается выше 106.
    expect(minY).toBeGreaterThanOrEqual(106);
    expect(minY).toBeLessThan(112);
    expect(g.player.onGround).toBe(true);
  });

  it('односторонний тент: сквозь снизу можно, сверху на нём стоим', () => {
    const g = createGame(LEVEL);
    g.teleport(424, 154);
    let minY = g.player.y;
    for (let i = 0; i < 90; i++) {
      g.update({ ...idle, jumpHeld: true, jumpPressed: i === 0 });
      minY = Math.min(minY, g.player.y);
    }
    expect(minY).toBeLessThan(136 - LEVEL.playerH);
    expect(g.player.onGround).toBe(true);
    expect(g.player.y).toBe(136 - LEVEL.playerH);
  });

  it('бег: разгон до runSpeed, ограничение скорости, остановка', () => {
    const g = createGame(LEVEL);
    g.teleport(300, 154);
    step(g, 30, walkRight);
    expect(g.player.vx).toBeCloseTo(PHYS.runSpeed, 5);
    expect(g.player.onGround).toBe(true);
    const before = g.player.x;
    step(g, 30, walkRight);
    expect(g.player.x - before).toBeCloseTo(PHYS.runSpeed * 0.5, 0);
    step(g, 30, idle);
    expect(g.player.vx).toBe(0);
    const afterStop = g.player.x;
    step(g, 20, idle);
    expect(g.player.x).toBe(afterStop);
  });

  it('прыжок через первый провал перелетает на дальний берег', () => {
    const g = createGame(LEVEL);
    g.teleport(212, 154);
    for (let i = 0; i < 90; i++) {
      g.update({ ...walkRight, jumpHeld: true, jumpPressed: i === 0 });
    }
    expect(g.deaths).toBe(0);
    expect(g.player.onGround).toBe(true);
    expect(g.player.y).toBe(154);
    expect(g.player.x).toBeGreaterThanOrEqual(280 - LEVEL.playerW);
    expect(g.player.x + g.player.w).toBeGreaterThan(280);
  });

  it('без прыжка с края провала почтальон падает в воду', () => {
    const g = createGame(LEVEL);
    g.teleport(212, 154);
    const events: GameEvent[] = [];
    for (let i = 0; i < 120; i++) {
      g.update(walkRight);
      events.push(...g.takeEvents());
      if (g.deaths > 0) break;
    }
    expect(g.deaths).toBe(1);
    expect(events.some((e) => e.type === 'splash')).toBe(true);
    expect(events.some((e) => e.type === 'respawn')).toBe(true);
    expect(g.player.x).toBe(LEVEL.spawn.x - LEVEL.playerW / 2);
    expect(g.player.y).toBe(LEVEL.spawn.y - LEVEL.playerH);
  });

  it('ящик перепрыгивается с разбега, без застревания в стене', () => {
    const g = createGame(LEVEL);
    g.teleport(60, 154);
    step(g, 40, walkRight);
    expect(g.player.x).toBe(96 - LEVEL.playerW);
    for (let i = 0; i < 80; i++) {
      g.update({ ...walkRight, jumpHeld: true, jumpPressed: i === 0 });
    }
    expect(g.player.x).toBeGreaterThan(96);
    expect(g.player.onGround).toBe(true);
  });
});

describe('Письмо до восхода: сбор, ящик, исходы', () => {
  it('письмо 1 собирается на ящике и сообщает событием', () => {
    const g = createGame(LEVEL);
    grabLetter(g, 0);
    const events = g.takeEvents();
    expect(g.letters).toBe(1);
    expect(g.collected).toEqual([true, false, false]);
    expect(events.filter((e) => e.type === 'letter')).toEqual([{ type: 'letter', index: 0 }]);
    expect(g.player.onGround).toBe(true);
  });

  it('при сборе письма герой на миг замирает в позе радости', () => {
    const g = createGame(LEVEL);
    g.teleport(114, 99);
    for (let i = 0; i < 60 && g.letters === 0; i++) g.update(idle);
    expect(g.letters).toBe(1);
    expect(g.cheerTimer).toBeGreaterThan(0.2);
    step(g, 30, idle);
    expect(g.cheerTimer).toBe(0);
  });

  it('письмо 2 собирается на тенте лавки', () => {
    const g = createGame(LEVEL);
    grabLetter(g, 1);
    expect(g.collected).toEqual([false, true, false]);
    expect(g.player.y).toBe(136 - LEVEL.playerH);
  });

  it('письмо 3 собирается на строительных лесах', () => {
    const g = createGame(LEVEL);
    grabLetter(g, 2);
    expect(g.collected).toEqual([false, false, true]);
    expect(g.player.y).toBe(132 - LEVEL.playerH);
  });

  it('письмо нельзя собрать дважды', () => {
    const g = createGame(LEVEL);
    grabLetter(g, 0);
    g.takeEvents();
    g.teleport(60, 154);
    step(g, 5);
    grabLetter(g, 0);
    const events = g.takeEvents().filter((e) => e.type === 'letter');
    expect(events).toHaveLength(0);
    expect(g.letters).toBe(1);
  });

  it('ящик без писем не завершает уровень и просит остальные', () => {
    const g = createGame(LEVEL);
    goToGoal(g);
    const events = g.takeEvents();
    expect(g.phase).toBe('playing');
    expect(g.hintTimer).toBeGreaterThan(0);
    expect(events.filter((e) => e.type === 'locked')).toHaveLength(1);
    // Повторное касание в пределах паузы не спамит событие.
    step(g, 20, { ...idle, left: true });
    goToGoal(g);
    expect(g.takeEvents().filter((e) => e.type === 'locked')).toHaveLength(0);
  });

  it('ящик с двумя письмами тоже не завершает уровень', () => {
    const g = createGame(LEVEL);
    grabLetter(g, 0);
    grabLetter(g, 1);
    goToGoal(g);
    expect(g.phase).toBe('playing');
    expect(g.letters).toBe(2);
    expect(g.takeEvents().some((e) => e.type === 'locked')).toBe(true);
  });

  it('победа только у ящика со всеми тремя письмами', () => {
    const g = createGame(LEVEL);
    collectAll(g);
    expect(g.phase).toBe('playing');
    expect(g.letters).toBe(3);
    g.takeEvents();
    goToGoal(g);
    const events = g.takeEvents();
    const win = events.find((e) => e.type === 'win');
    expect(win).toBeDefined();
    expect(g.phase).toBe('won');
    expect(g.newBest).toBe(true);
    expect(g.best).toBeCloseTo(g.timeLimit - g.timeLeft, 2);
    expect(g.rank?.code).toBe('S');
    if (win && win.type === 'win') {
      expect(win.newBest).toBe(true);
      expect(win.time).toBeGreaterThan(0);
      expect(win.rank.title).toBe('Мастер почты');
    }
  });

  it('после победы часы стоят и игрок не двигается', () => {
    const g = createGame(LEVEL);
    collectAll(g);
    goToGoal(g);
    const frozen: Snapshot = g.snapshot();
    step(g, 120, walkRight);
    const after = g.snapshot();
    expect(after.timeLeft).toBe(frozen.timeLeft);
    expect(after.x).toBe(frozen.x);
    expect(g.phase).toBe('won');
  });

  it('таймер идёт по 1/60 с и за 90 секунд простоя наступает поражение', () => {
    const g = createGame(LEVEL);
    step(g, 60, idle);
    expect(g.timeLeft).toBeCloseTo(89, 6);
    const events: GameEvent[] = [];
    for (let i = 0; i < 90 * 60; i++) {
      g.update(idle);
      events.push(...g.takeEvents());
    }
    expect(g.phase).toBe('lost');
    expect(g.timeLeft).toBe(0);
    expect(g.rank).toBeNull();
    expect(events.some((e) => e.type === 'lose')).toBe(true);
    const lastX = g.player.x;
    step(g, 30, walkRight);
    expect(g.player.x).toBe(lastX);
    expect(g.phase).toBe('lost');
  });

  it('падение в воду возвращает к последнему чекпоинту, таймер продолжает идти', () => {
    const g = createGame(LEVEL);
    step(g, 30, idle);
    const before = g.timeLeft;
    g.takeEvents();
    g.teleport(240, 170);
    let events: GameEvent[] = [];
    for (let i = 0; i < 60 && g.deaths === 0; i++) {
      g.update(idle);
      events.push(...g.takeEvents());
    }
    expect(g.deaths).toBe(1);
    expect(g.phase).toBe('playing');
    expect(g.player.x).toBe(LEVEL.spawn.x - LEVEL.playerW / 2);
    expect(g.player.y).toBe(LEVEL.spawn.y - LEVEL.playerH);
    expect(g.player.vx).toBe(0);
    expect(g.player.vy).toBe(0);
    expect(g.player.onGround).toBe(true);
    expect(events.map((e) => e.type)).toEqual(['splash', 'respawn']);
    expect(g.timeLeft).toBeLessThan(before);
    expect(g.timeLeft).toBeGreaterThan(85);
    expect(g.timeLeft).toBeCloseTo(before - (g.steps - 30) * DT, 6);
  });

  it('чекпоинт 1 становится точкой возврата после падения во втором провале', () => {
    const g = createGame(LEVEL);
    g.teleport(300, 154);
    step(g, 1);
    expect(g.checkpoint).toBe(1);
    expect(g.takeEvents()).toContainEqual({ type: 'checkpoint', index: 1 });
    // Дом больше не висит над второй водой: провал теперь один, у 688..716.
    g.teleport(700, 185);
    for (let i = 0; i < 60 && g.deaths === 0; i++) g.update(idle);
    expect(g.deaths).toBe(1);
    expect(g.player.x).toBe(300 - LEVEL.playerW / 2);
    expect(g.player.y).toBe(154);
  });

  it('чекпоинт 2 и 3 срабатывают, а возврат назад их не сбрасывает', () => {
    const g = createGame(LEVEL);
    g.teleport(620, 154);
    step(g, 1);
    g.teleport(950, 154);
    step(g, 1);
    expect(g.checkpoint).toBe(3);
    g.takeEvents();
    g.teleport(300, 154);
    step(g, 1);
    expect(g.checkpoint).toBe(3);
    expect(g.takeEvents().filter((e) => e.type === 'checkpoint')).toHaveLength(0);
    // Чекпоинт 3 это уже правый берег, после падения в воду игрок возвращается туда.
    g.teleport(700, 185);
    for (let i = 0; i < 60 && g.deaths === 0; i++) g.update(idle);
    expect(g.player.x).toBe(950 - LEVEL.playerW / 2);
  });

  it('пауза останавливает часы и движение, продолжение возвращает игру', () => {
    const g = createGame(LEVEL);
    step(g, 10, walkRight);
    g.pause();
    const frozen = g.snapshot();
    step(g, 90, walkRight);
    expect(g.phase).toBe('paused');
    expect(g.timeLeft).toBe(frozen.timeLeft);
    expect(g.player.x).toBe(frozen.x);
    expect(g.steps).toBe(frozen.steps);
    g.togglePause();
    expect(g.phase).toBe('playing');
    g.update(walkRight);
    expect(g.timeLeft).toBeLessThan(frozen.timeLeft);
    expect(g.player.x).toBeGreaterThan(frozen.x);
  });

  it('рестарт сбрасывает забег, но сохраняет лучшее время', () => {
    const g = createGame(LEVEL);
    collectAll(g);
    g.teleport(300, 154);
    step(g, 1);
    g.takeEvents();
    goToGoal(g);
    const best = g.best;
    expect(best).not.toBeNull();
    g.reset();
    const s = g.snapshot();
    expect(s.phase).toBe('playing');
    expect(s.letters).toBe(0);
    expect(s.collected).toEqual([false, false, false]);
    expect(s.timeLeft).toBe(90);
    expect(s.checkpoint).toBe(0);
    expect(s.deaths).toBe(0);
    expect(s.newBest).toBe(false);
    expect(s.rank).toBeNull();
    expect(s.best).toBe(best);
    expect(s.x).toBe(LEVEL.spawn.x - LEVEL.playerW / 2);
    expect(s.y).toBe(LEVEL.spawn.y - LEVEL.playerH);
    expect(g.takeEvents()).toEqual([]);
  });

  it('лучшее время не ухудшается, а новый рекорд его обновляет', () => {
    const slow = createGame(LEVEL, { best: 0.5 });
    collectAll(slow);
    goToGoal(slow);
    expect(slow.newBest).toBe(false);
    expect(slow.best).toBe(0.5);
    expect(slow.phase).toBe('won');

    const fast = createGame(LEVEL, { best: 5 });
    collectAll(fast);
    fast.setTimeLeft(89);
    goToGoal(fast);
    expect(fast.newBest).toBe(true);
    expect(fast.best).toBeLessThan(5);
    expect(fast.best).toBeCloseTo(fast.timeLimit - fast.timeLeft, 2);
    expect(fast.best).toBeLessThan(5);
    const win = fast.takeEvents().find((e) => e.type === 'win');
    expect(win && win.type === 'win' ? win.newBest : null).toBe(true);
  });

  it('звания: S до 50 с, A до 70 с, B до 90 с', () => {
    expect(rankFor(12.5).code).toBe('S');
    expect(rankFor(50).code).toBe('S');
    expect(rankFor(50.01).code).toBe('A');
    expect(rankFor(70).code).toBe('A');
    expect(rankFor(70.01).code).toBe('B');
    expect(rankFor(89.9).code).toBe('B');
    expect(rankFor(70.01).title).toBe('Успел до восхода');
  });

  it('детерминированность: одинаковая последовательность ввода даёт одинаковый снимок', () => {
    const inputs: InputFrame[] = [];
    for (let i = 0; i < 720; i++) {
      const jump = i % 53 === 0 || i % 53 === 1;
      inputs.push({
        left: i % 240 > 180,
        right: i % 240 <= 120,
        jumpHeld: i % 53 < 12,
        jumpPressed: jump,
      });
    }
    const a = new PismoGame(LEVEL);
    const b = new PismoGame(LEVEL);
    const eventsA: GameEvent[] = [];
    const eventsB: GameEvent[] = [];
    for (const input of inputs) {
      a.update(input);
      b.update(input);
      eventsA.push(...a.takeEvents());
      eventsB.push(...b.takeEvents());
    }
    expect(a.snapshot()).toEqual(b.snapshot());
    expect(eventsA).toEqual(eventsB);
    expect(a.snapshot().steps).toBe(720);
  });
});
