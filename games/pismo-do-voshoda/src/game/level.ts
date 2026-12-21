import type { LevelDef } from './types';

/** Внутреннее разрешение кадра 16:9. */
export const VIEW = { w: 384, h: 216 } as const;

/**
 * Кампания «Письмо до восхода»: три района одного утреннего рейса.
 * Координаты в пикселях, Y вниз. Прыжок героя поднимает примерно на 53 px
 * и переносит примерно на 70 px, поэтому все пролёты оставлены с запасом.
 */
export const LEVELS: readonly LevelDef[] = [
  {
    id: 'sloboda',
    title: 'Тихая слобода',
    subtitle: 'Первый район на пути к почтовой конторе',
    theme: 'street',
    width: 1152,
    height: 216,
    timeLimit: 90,
    deathY: 196,
    playerW: 12,
    playerH: 22,
    spawn: { id: 0, x: 48, y: 176 },
    solids: [
      // Земляные участки улицы. Между ними вода.
      // Дом с лавкой стоит только на твёрдом берегу: провал больше не режет его фасад.
      { x: 0, y: 176, w: 224, h: 40, kind: 'ground' },
      { x: 280, y: 176, w: 408, h: 40, kind: 'ground' },
      { x: 780, y: 176, w: 372, h: 40, kind: 'ground' },
      // Ящики: на первом лежит письмо 1, второй это ступень к строительным лесам.
      { x: 96, y: 152, w: 48, h: 24, kind: 'crate' },
      { x: 796, y: 156, w: 24, h: 20, kind: 'crate' },
    ],
    oneWays: [
      // Тент лавки: на нём письмо 2.
      { x: 400, y: 136, w: 64, h: 8, kind: 'awning' },
      // Камень посреди широкого канала.
      { x: 716, y: 160, w: 32, h: 12, kind: 'stone' },
      // Строительные леса: на них письмо 3.
      { x: 836, y: 132, w: 64, h: 7, kind: 'scaffold' },
    ],
    water: [
      { x: 224, y: 190, w: 56, h: 26 },
      { x: 688, y: 190, w: 28, h: 26 },
      { x: 748, y: 190, w: 32, h: 26 },
    ],
    letters: [
      { id: 1, x: 120, y: 139 },
      { id: 2, x: 432, y: 121 },
      { id: 3, x: 868, y: 116 },
    ],
    checkpoints: [
      { id: 1, x: 300, y: 176 },
      { id: 2, x: 620, y: 176 },
      { id: 3, x: 950, y: 176 },
    ],
    goal: { x: 1074, y: 142, w: 40, h: 34 },
    mailbox: { x: 1094, baseY: 176, w: 20, h: 30 },
  },
  {
    id: 'kryshi',
    title: 'Крыши и голубятни',
    subtitle: 'Второй район: короткие пролёты, слуховые окна и шаткие мостки',
    theme: 'rooftops',
    width: 1536,
    height: 216,
    timeLimit: 105,
    deathY: 228,
    playerW: 12,
    playerH: 22,
    spawn: { id: 0, x: 32, y: 176 },
    solids: [
      { x: 0, y: 176, w: 150, h: 64, kind: 'ground' },
      { x: 196, y: 160, w: 116, h: 80, kind: 'ground' },
      { x: 358, y: 140, w: 94, h: 100, kind: 'ground' },
      { x: 580, y: 112, w: 124, h: 128, kind: 'ground' },
      { x: 748, y: 144, w: 92, h: 96, kind: 'ground' },
      { x: 1062, y: 112, w: 88, h: 128, kind: 'ground' },
      { x: 1192, y: 144, w: 78, h: 96, kind: 'ground' },
      { x: 1310, y: 160, w: 226, h: 80, kind: 'ground' },
    ],
    oneWays: [
      { x: 488, y: 128, w: 56, h: 8, kind: 'roof' },
      { x: 872, y: 116, w: 72, h: 7, kind: 'scaffold' },
      { x: 976, y: 132, w: 56, h: 6, kind: 'plank' },
    ],
    water: [],
    letters: [
      { id: 1, x: 244, y: 146 },
      { id: 2, x: 640, y: 98 },
      { id: 3, x: 906, y: 102 },
      { id: 4, x: 1004, y: 118 },
    ],
    checkpoints: [
      { id: 1, x: 214, y: 160 },
      { id: 2, x: 602, y: 112 },
      { id: 3, x: 1082, y: 112 },
      { id: 4, x: 1332, y: 160 },
    ],
    goal: { x: 1450, y: 126, w: 40, h: 34 },
    mailbox: { x: 1470, baseY: 160, w: 20, h: 30 },
  },
  {
    id: 'vorchuny',
    title: 'Площадь ворчунов',
    subtitle: 'Третий район: зелёные вредители так и норовят утащить письма',
    theme: 'square',
    width: 1344,
    height: 216,
    timeLimit: 110,
    deathY: 196,
    playerW: 12,
    playerH: 22,
    spawn: { id: 0, x: 40, y: 176 },
    solids: [
      { x: 0, y: 176, w: 272, h: 40, kind: 'ground' },
      { x: 320, y: 176, w: 336, h: 40, kind: 'ground' },
      { x: 708, y: 176, w: 292, h: 40, kind: 'ground' },
      { x: 1048, y: 176, w: 296, h: 40, kind: 'ground' },
      { x: 100, y: 156, w: 24, h: 20, kind: 'crate' },
      { x: 486, y: 156, w: 28, h: 20, kind: 'crate' },
      { x: 870, y: 156, w: 28, h: 20, kind: 'crate' },
    ],
    oneWays: [
      { x: 110, y: 152, w: 60, h: 8, kind: 'awning' },
      { x: 494, y: 132, w: 68, h: 7, kind: 'scaffold' },
      { x: 886, y: 136, w: 60, h: 8, kind: 'awning' },
    ],
    water: [
      { x: 272, y: 190, w: 48, h: 26 },
      { x: 656, y: 190, w: 52, h: 26 },
      { x: 1000, y: 190, w: 48, h: 26 },
    ],
    letters: [
      { id: 1, x: 140, y: 140 },
      { id: 2, x: 530, y: 120 },
      { id: 3, x: 916, y: 124 },
    ],
    checkpoints: [
      // Флажок стоит на твёрдом берегу сразу за первым провалом, а не над водой.
      { id: 1, x: 326, y: 176 },
      { id: 2, x: 628, y: 176 },
      { id: 3, x: 972, y: 176 },
    ],
    goal: { x: 1270, y: 142, w: 44, h: 34 },
    mailbox: { x: 1290, baseY: 176, w: 20, h: 30 },
    enemies: [
      { id: 1, x: 180, y: 158, w: 16, h: 18, minX: 160, maxX: 252, speed: 26, dir: 1 },
      { id: 2, x: 352, y: 158, w: 16, h: 18, minX: 352, maxX: 480, speed: 34, dir: 1 },
      { id: 3, x: 722, y: 158, w: 16, h: 18, minX: 716, maxX: 858, speed: 28, dir: -1 },
      { id: 4, x: 1064, y: 158, w: 16, h: 18, minX: 1054, maxX: 1228, speed: 38, dir: 1 },
    ],
  },
];

/** Первый уровень: прежний импорт сохранён для совместимости. */
export const LEVEL: LevelDef = LEVELS[0];
