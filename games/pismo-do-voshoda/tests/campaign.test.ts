import { describe, expect, it } from 'vitest';
import { LEVELS, createGame } from '../src/game';
import type { GameEvent, InputFrame, LevelDef } from '../src/game';

const idle: InputFrame = { left: false, right: false, jumpPressed: false, jumpHeld: false };
const run: InputFrame = { left: false, right: true, jumpPressed: false, jumpHeld: false };
const level = (id: string): LevelDef => LEVELS.find((l) => l.id === id)!;

describe('Кампания: три района', () => {
  it('данные районов согласованы, а вода и флажки стоят на своих местах', () => {
    expect(LEVELS.map((l) => l.id)).toEqual(['sloboda', 'kryshi', 'vorchuny']);
    expect(new Set(LEVELS.map((l) => l.id)).size).toBe(3);
    expect(LEVELS.map((l) => l.letters.length)).toEqual([3, 4, 3]);
    expect(LEVELS[0].theme).toBe('street');
    expect(LEVELS[1].theme).toBe('rooftops');
    expect(LEVELS[2].theme).toBe('square');
    expect(LEVELS[1].width).toBeGreaterThan(LEVELS[0].width);
    expect(LEVELS[1].oneWays.length).toBeGreaterThan(0);
    expect(LEVELS[2].enemies?.length).toBe(4);
    for (const item of LEVELS) {
      // Каждый чекпоинт должен стоять над твёрдой землёй, иначе респавн утопит героя.
      for (const cp of item.checkpoints) {
        const solid = item.solids.find((s) => cp.x >= s.x && cp.x <= s.x + s.w && s.y === cp.y);
        expect(solid, `${item.id}: чекпоинт ${cp.id} над водой`).toBeTruthy();
      }
      // Цель достижима по высоте и не висит в воздухе.
      expect(item.goal.y + item.goal.h).toBeLessThanOrEqual(item.height);
      for (const enemy of item.enemies ?? []) {
        const ground = item.solids.find(
          (s) =>
            s.kind === 'ground' &&
            s.y === enemy.y + enemy.h &&
            enemy.minX >= s.x &&
            enemy.maxX <= s.x + s.w,
        );
        expect(ground, `${item.id}: ворчун ${enemy.id} выходит за твёрдый берег`).toBeTruthy();
      }
    }
  });

  it('второй район проходится настоящим вводом: прыжки по крышам, все 4 письма', () => {
    const g = createGame(level('kryshi'), { timeLimit: 105 });
    // Онлайн-бот: держит вправо и прыгает с полным удержанием кнопки у краёв крыш.
    const jumpAt = [136, 296, 438, 522, 686, 828, 932, 1020, 1138, 1258];
    let next = 0;
    const events: GameEvent[] = [];
    for (let i = 0; i < 105 * 60 && g.phase === 'playing'; i++) {
      const press = g.player.onGround && next < jumpAt.length && g.player.x >= jumpAt[next];
      if (press) {
        next += 1;
        g.update({ ...run, jumpPressed: true, jumpHeld: true });
      } else {
        g.update({ ...run, jumpHeld: !g.player.onGround });
      }
      events.push(...g.takeEvents());
    }
    expect(g.phase).toBe('won');
    expect(g.deaths).toBe(0);
    expect(g.letters).toBe(4);
    expect(g.checkpoint).toBe(4);
    expect(g.elapsed).toBeLessThan(105);
    expect(events.filter((e) => e.type === 'letter')).toHaveLength(4);
  });

  it('третий район проходится настоящим вводом: письма на навесах и ворчуны', () => {
    const g = createGame(level('vorchuny'), { timeLimit: 110 });
    const events: GameEvent[] = [];
    let leftAwning = false;
    for (let i = 0; i < 110 * 60 && g.phase === 'playing'; i++) {
      const p = g.player;
      let jump = false;
      const carrier = g.enemies.find((e) => e.carrying !== null);
      const input: InputFrame = carrier
        ? { ...idle, left: carrier.x + carrier.w / 2 < p.x + p.w / 2, right: carrier.x + carrier.w / 2 > p.x + p.w / 2 }
        : { ...run };
      if (p.onGround && !carrier) {
        // Первое письмо: прыжок с земли на навес, затем ждём, пока ворчун уйдёт влево.
        if (p.y === 154 && p.x >= 74 && p.x < 100 && !g.collected[0]) jump = true;
        if (p.y === 130 && g.collected[0] && !leftAwning && g.enemies[0].x <= 170) {
          leftAwning = true;
          jump = true;
        }
        // Провалы и высокие навесы: прыгаем у самого края.
        if (p.y === 154 && p.x >= 258 && p.x < 280 && g.checkpoint === 0) jump = true;
        if (!g.collected[1] && p.y === 154 && p.x >= 448 && p.x < 486) jump = true;
        if (p.y === 154 && p.x >= 640 && p.x < 656 && g.checkpoint >= 1) jump = true;
        if (!g.collected[2] && p.y === 154 && p.x >= 830 && p.x < 870) jump = true;
        if (p.y === 154 && p.x >= 986 && p.x < 1000 && g.checkpoint === 3) jump = true;
        // Ворчун на пути: перепрыгиваем, когда он совсем близко.
        for (const e of g.enemies) {
          if (p.y + p.h > e.y + 4 && e.x + e.w > p.x && e.x - (p.x + p.w) < 30) jump = true;
        }
      }
      g.update({ ...input, jumpPressed: jump, jumpHeld: jump || !p.onGround });
      events.push(...g.takeEvents());
    }
    expect(g.phase).toBe('won');
    expect(g.letters).toBe(3);
    expect(g.deaths).toBe(0);
    // По пути ворчун действительно крадёт письмо, а герой догоняет и возвращает его.
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['theft', 'recover', 'win']));
  });

  it('ворчун крадёт последнее собранное письмо, а касание возвращает его', () => {
    const g = createGame(level('vorchuny'));
    g.teleport(134, 124);
    g.update(idle);
    expect(g.collected).toEqual([true, false, false]);
    g.takeEvents();

    const burglar = g.enemies[0];
    g.teleport(burglar.x + 4, 154);
    g.update(idle);
    expect(g.letters).toBe(0);
    expect(g.collected).toEqual([false, false, false]);
    expect(burglar.carrying).toBe(0);
    expect(g.guardTimer).toBeGreaterThan(0);
    expect(g.hintKind).toBe('theft');
    expect(g.takeEvents()).toContainEqual({
      type: 'theft',
      index: 0,
      enemy: burglar.id,
      x: expect.any(Number),
      y: expect.any(Number),
    });

    // Пока охранная пауза не прошла, письмо остаётся у воришки.
    for (let i = 0; i < 40; i++) g.update(idle);
    expect(burglar.carrying).toBe(0);
    while (g.guardTimer > 0) g.update(idle);
    g.takeEvents();
    g.teleport(burglar.x + 3, 154);
    g.update(idle);
    expect(g.letters).toBe(1);
    expect(g.collected).toEqual([true, false, false]);
    expect(burglar.carrying).toBeNull();
    expect(burglar.stunned).toBe(true);
    expect(g.hintKind).toBe('recover');
    expect(g.takeEvents().some((e) => e.type === 'recover' && e.index === 0)).toBe(true);
  });

  it('без писем ворчун только оглушает сам себя, а украденное не пропадает при респавне', () => {
    const g = createGame(level('vorchuny'));
    const enemy = g.enemies[0];
    g.teleport(enemy.x, 154);
    g.update(idle);
    expect(g.letters).toBe(0);
    expect(g.hintKind).toBe('bump');
    expect(enemy.stunned).toBe(true);
    expect(g.takeEvents().some((e) => e.type === 'bump')).toBe(true);

    g.reset();
    g.takeEvents();
    g.teleport(134, 124);
    g.update(idle);
    const again = g.enemies[0];
    g.teleport(again.x + 4, 154);
    g.update(idle);
    expect(again.carrying).toBe(0);
    g.teleport(280, 185);
    for (let i = 0; i < 60 && g.deaths === 0; i++) g.update(idle);
    expect(g.deaths).toBe(1);
    expect(g.player.x).toBe(level('vorchuny').spawn.x - level('vorchuny').playerW / 2);
    expect(again.carrying).toBe(0);
    expect(g.letters).toBe(0);
    expect(g.collected[0]).toBe(false);
  });
});
