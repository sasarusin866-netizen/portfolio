import { describe, expect, it } from 'vitest';
import lamplighterPng from '../public/assets/posters/lamplighter.png?inline';
import postmasterPng from '../public/assets/posters/postmaster.png?inline';
import {
  LEVELS,
  POSTER_HEIGHT,
  POSTER_IDS,
  POSTER_MOUNTS,
  POSTER_WIDTH,
  SQUARE_LAMP_XS,
  VIEW,
  postersFor,
} from '../src/game';

const posterInline: Record<string, string> = { postmaster: postmasterPng, lamplighter: lamplighterPng };

describe('Плакаты на фасадах', () => {
  it('на каждом районе ровно два плаката, по одному на дом', () => {
    for (const level of LEVELS) {
      const mounts = postersFor(level.id);
      expect(mounts, level.id).toHaveLength(2);
      expect(new Set(mounts.map((m) => m.facadeId)).size, level.id).toBe(2);
      expect([...mounts.map((m) => m.posterId)].sort(), level.id).toEqual([...POSTER_IDS].sort());
    }
    expect(postersFor('unknown-level')).toEqual([]);
  });

  it('прямоугольники целые, в пределах района и не пересекаются', () => {
    for (const level of LEVELS) {
      const mounts = postersFor(level.id);
      for (const m of mounts) {
        expect([m.w, m.h, m.x, m.y].every(Number.isInteger), m.facadeId).toBe(true);
        expect(m.w, m.facadeId).toBe(POSTER_WIDTH);
        expect(m.h, m.facadeId).toBe(POSTER_HEIGHT);
        expect(m.x, m.facadeId).toBeGreaterThanOrEqual(0);
        expect(m.y, m.facadeId).toBeGreaterThanOrEqual(0);
        expect(m.x + m.w, m.facadeId).toBeLessThanOrEqual(level.width);
        expect(m.y + m.h, m.facadeId).toBeLessThanOrEqual(VIEW.h);
      }
      const [a, b] = mounts;
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      expect(overlap, level.id).toBe(false);
    }
  });

  it('привязка к домам совпадает с фактическими фасадами всех трёх тем', () => {
    const expected: Record<string, string[]> = {
      sloboda: ['sloboda-brick-92', 'sloboda-ochre-902'],
      kryshi: ['roof-358', 'roof-1310'],
      vorchuny: ['square-560', 'square-1119'],
    };
    expect(Object.keys(POSTER_MOUNTS).sort()).toEqual(LEVELS.map((l) => l.id).sort());
    for (const level of LEVELS) {
      expect(postersFor(level.id).map((m) => m.facadeId), level.id).toEqual(expected[level.id]);
    }
    const kryshi = LEVELS.find((l) => l.id === 'kryshi');
    for (const mount of postersFor('kryshi')) {
      const roof = kryshi?.solids.find((s) => `roof-${s.x}` === mount.facadeId);
      expect(roof, mount.facadeId).toBeDefined();
      expect(mount.x).toBeGreaterThanOrEqual(roof!.x);
      expect(mount.x + mount.w).toBeLessThanOrEqual(roof!.x + roof!.w);
      expect(mount.y).toBeGreaterThanOrEqual(roof!.y);
    }
  });

  it('готовые PNG имеют ровно 44x52 RGB-пикселя, без альфа-канала', () => {
    for (const id of POSTER_IDS) {
      const dataUrl = posterInline[id];
      expect(dataUrl, id).toMatch(/^data:image\/png;base64,/);
      const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
      const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(view.getUint32(16), id).toBe(POSTER_WIDTH);
      expect(view.getUint32(20), id).toBe(POSTER_HEIGHT);
      expect(bytes[24], id).toBe(8);
      expect(bytes[25], id).toBe(2);
      expect(bytes.length).toBeLessThan(8192);
    }
  });

  it('плакаты, флажки, фонари и вывески площади не перекрывают друг друга', () => {
    const overlaps = (
      a: { x: number; y: number; w: number; h: number },
      b: { x: number; y: number; w: number; h: number },
    ): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const level of LEVELS) {
      for (const mount of postersFor(level.id)) {
        for (const cp of level.checkpoints) {
          // Верхняя перекладина столба выступает левее стойки на 2 px; вымпел — правее на 14 px.
          const flag = { x: cp.x - 2, y: cp.y - 30, w: 16, h: 31 };
          expect(overlaps(mount, flag), `${mount.facadeId} / чекпоинт ${cp.id}`).toBe(false);
        }
        if (level.id !== 'vorchuny') continue;
        for (const cx of SQUARE_LAMP_XS) {
          // Учитываем кронштейн, основание и светящиеся точки вокруг фонаря.
          const post = { x: cx - 13, y: 99, w: 27, h: 78 };
          expect(overlaps(mount, post), `${mount.facadeId} / фонарь ${cx}`).toBe(false);
        }
      }
    }
    // Дом square-1205 не занят плакатом: его табличка рисуется по hx+6, ширина 22.
    // Фонарь не должен закрывать даже её внешнюю тёмную рамку.
    const sign = { x: 1211, y: 157, w: 22, h: 11 };
    for (const cx of SQUARE_LAMP_XS) {
      const post = { x: cx - 13, y: 99, w: 27, h: 78 };
      expect(overlaps(post, sign), `фонарь ${cx} / вывеска дома square-1205`).toBe(false);
    }
  });
});
