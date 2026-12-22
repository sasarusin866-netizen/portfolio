/**
 * Отрисовка «Письма до восхода». Миры, персонажи и эффекты рисуются кодом;
 * единственные растровые ассеты — два маленьких декоративных плаката на стенах.
 * Слои неба, параллакса и улицы запекаются один раз в offscreen-canvas,
 * динамика (вода, письма, ящик, герой, частицы) рисуется каждый кадр.
 * Внутреннее разрешение 384x216, соседние пиксели не сглаживаются.
 */
import { LEVEL, VIEW } from './game/level';
import type { PismoGame } from './game/game';
import type { EnemyView, GameEvent, LevelDef, LevelTheme, OneWay } from './game/types';
import { POSTER_FILES, POSTER_HEIGHT, POSTER_IDS, POSTER_WIDTH, SQUARE_LAMP_XS, postersFor } from './game/posters';
import type { PosterId } from './game/posters';

type Ctx = CanvasRenderingContext2D;

// ---------------------------------------------------------------------------
// Плакаты: грузятся до первого кадра, рисуются только в мировом слое.
// ---------------------------------------------------------------------------

const posterArt: Partial<Record<PosterId, HTMLImageElement>> = {};

/** Загрузить оба готовых PNG (44x52). Ошибка загрузки не ломает игру. */
export function loadPosterArt(baseUrl: string): Promise<boolean> {
  if (typeof Image === 'undefined') return Promise.resolve(false);
  const loads = POSTER_IDS.map((id) => new Promise<boolean>((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      if (image.naturalWidth === POSTER_WIDTH && image.naturalHeight === POSTER_HEIGHT) {
        posterArt[id] = image;
        resolve(true);
      } else {
        resolve(false);
      }
    };
    image.onerror = () => resolve(false);
    image.src = `${baseUrl}${POSTER_FILES[id]}`;
  }));
  return Promise.all(loads).then((loaded) => loaded.every(Boolean));
}

function drawPosters(x: Ctx, level: LevelDef): void {
  for (const mount of postersFor(level.id)) {
    const image = posterArt[mount.posterId];
    if (!image) continue;
    // Один логический пиксель плаката = один пиксель мира, без сглаживания.
    x.drawImage(image, mount.x, mount.y, mount.w, mount.h);
  }
}

export const PALETTE = {
  ink: '#1F2723',
  paper: '#F2EADB',
  paperDark: '#E6DBC6',
  brick: '#B5482E',
  brickLight: '#D06A48',
  brickDark: '#7E3222',
  ochre: '#C48B2C',
  ochreLight: '#E3B055',
  ochrePale: '#F3D592',
  pine: '#2E5B4E',
  pineLight: '#3F7362',
  dustBlue: '#6E7F8F',
  skin: '#E3B78C',
  skinShade: '#C08E63',
  water: '#3D6270',
  waterLight: '#7FA3AC',
  waterFoam: '#C9D7CE',
  waterDeep: '#2E5265',
} as const;

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeLayer(w: number, h: number): { c: HTMLCanvasElement; x: Ctx } {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d');
  if (!x) throw new Error('Canvas 2D недоступен');
  x.imageSmoothingEnabled = false;
  return { c, x };
}

/** Заливка прямоугольника с целыми координатами. */
function R(x: Ctx, px: number, py: number, w: number, h: number, color: string): void {
  if (w <= 0 || h <= 0) return;
  x.fillStyle = color;
  x.fillRect(Math.round(px), Math.round(py), Math.round(w), Math.round(h));
}

// ---------------------------------------------------------------------------
// Небо: плоские полосы с дизерингом Байера 4x4 на стыках.
// ---------------------------------------------------------------------------

const SKY_BANDS: ReadonlyArray<readonly [number, string]> = [
  [0, '#2F4257'],
  [22, '#3A4E63'],
  [44, '#485D71'],
  [68, '#5B7082'],
  [100, '#74838D'],
  [128, '#978F85'],
  [162, '#DBAE68'],
];

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Стык двух полос: оба цвета перемешиваются в сетке Байера. */
function ditherSeam(x: Ctx, y0: number, upper: string, lower: string, w: number): void {
  for (let dy = -4; dy < 5; dy++) {
    const y = y0 + dy;
    if (y < 0 || y >= VIEW.h) continue;
    const t = dy < 0 ? (dy + 5) / 10 : (4.5 - dy) / 10;
    for (let xx = 0; xx < w; xx++) {
      const threshold = (BAYER4[((y & 3) << 2) | (xx & 3)] + 0.5) / 16;
      if (threshold < t) {
        x.fillStyle = dy < 0 ? lower : upper;
        x.fillRect(xx, y, 1, 1);
      }
    }
  }
}

const SKY_THEMES: Record<LevelTheme, ReadonlyArray<readonly [number, string]>> = {
  street: SKY_BANDS,
  rooftops: [
    [0, '#27374E'],
    [24, '#38445F'],
    [48, '#535374'],
    [74, '#795C7C'],
    [102, '#A66679'],
    [130, '#D1836F'],
    [162, '#F0B172'],
  ],
  square: [
    [0, '#46627F'],
    [24, '#607691'],
    [50, '#8D8299'],
    [78, '#BE8790'],
    [108, '#E29882'],
    [138, '#F6BC7E'],
    [166, '#FFE0A0'],
  ],
};

function buildSky(theme: LevelTheme): HTMLCanvasElement {
  const { c, x } = makeLayer(VIEW.w, VIEW.h);
  const bands = SKY_THEMES[theme];
  for (let i = 0; i < bands.length; i++) {
    const [y0, color] = bands[i];
    const y1 = i + 1 < bands.length ? bands[i + 1][0] : VIEW.h;
    R(x, 0, y0, VIEW.w, y1 - y0, color);
  }
  for (let i = 1; i < bands.length; i++) {
    ditherSeam(x, bands[i][0], bands[i - 1][1], bands[i][1], VIEW.w);
  }

  // Звёзды: только в верхних, ещё тёмных полосах.
  const rnd = mulberry32(41);
  const starCount = theme === 'rooftops' ? 18 : theme === 'square' ? 6 : 30;
  for (let i = 0; i < starCount; i++) {
    const sx = Math.floor(rnd() * VIEW.w);
    const sy = 2 + Math.floor(rnd() * 58);
    const bright = rnd() < 0.3;
    R(x, sx, sy, 1, 1, bright ? '#E9DFC9' : '#A9B7C2');
    if (bright && rnd() < 0.5) {
      R(x, sx - 1, sy, 1, 1, '#93A5B2');
      R(x, sx + 1, sy, 1, 1, '#93A5B2');
      R(x, sx, sy - 1, 1, 1, '#93A5B2');
    }
  }

  // Плоские облака: сверху светлее, по низу редкий дизеринг.
  interface Cloud {
    x: number;
    y: number;
    w: number;
    color: string;
    shade: string;
  }
  const clouds: Cloud[] =
    theme === 'rooftops'
      ? [
          { x: 22, y: 48, w: 78, color: '#626486', shade: '#7B6A8B' },
          { x: 118, y: 76, w: 96, color: '#886B88', shade: '#9B7690' },
          { x: 230, y: 40, w: 66, color: '#5C5C7E', shade: '#78718D' },
          { x: 300, y: 68, w: 88, color: '#9A778E', shade: '#AF7F90' },
          { x: 62, y: 100, w: 112, color: '#C08A87', shade: '#D09787' },
          { x: 232, y: 100, w: 100, color: '#D39989', shade: '#E3A483' },
        ]
      : theme === 'square'
        ? [
            { x: 30, y: 44, w: 78, color: '#B58B95', shade: '#C59A9A' },
            { x: 126, y: 68, w: 90, color: '#D0938B', shade: '#DF9D8A' },
            { x: 236, y: 38, w: 68, color: '#A7869A', shade: '#BA93A0' },
            { x: 292, y: 76, w: 90, color: '#E2A181', shade: '#F1B17D' },
            { x: 56, y: 104, w: 110, color: '#F2BD86', shade: '#FFD393' },
          ]
        : [
            { x: 22, y: 54, w: 78, color: '#677B8B', shade: '#7B8B97' },
            { x: 118, y: 82, w: 96, color: '#8A9297', shade: '#9A9C9A' },
            { x: 230, y: 46, w: 66, color: '#5F7486', shade: '#738593' },
            { x: 300, y: 74, w: 88, color: '#8792A0', shade: '#999A9C' },
            { x: 62, y: 106, w: 112, color: '#A39D96', shade: '#B4A896' },
            { x: 232, y: 104, w: 100, color: '#A6A099', shade: '#B7AB98' },
            { x: 322, y: 122, w: 90, color: '#C1A98F', shade: '#CFB18A' },
          ];
  for (const cl of clouds) {
    const { x: cx, y: cy, w, color, shade } = cl;
    R(x, cx + 6, cy, w - 12, 3, shade);
    R(x, cx + 3, cy + 2, w - 6, 3, shade);
    R(x, cx, cy + 4, w, 5, shade);
    R(x, cx + 4, cy + 9, w - 8, 2, color);
    R(x, cx + Math.round(w * 0.14), cy - 2, Math.round(w * 0.36), 3, shade);
    R(x, cx + Math.round(w * 0.2), cy - 4, Math.round(w * 0.2), 2, shade);
    R(x, cx + Math.round(w * 0.58), cy + 1, Math.round(w * 0.24), 3, shade);
    R(x, cx - 4, cy + 6, 10, 2, color);
    R(x, cx + w - 2, cy + 7, 8, 2, color);
    // Дизеринг нижней кромки: облако тает в небе.
    for (let i = 0; i < w - 16; i++) {
      if ((i + cy) % 2 === 0) R(x, cx + 8 + i, cy + 11, 1, 1, color);
      if ((i + cy) % 5 === 0) R(x, cx + 8 + i, cy + 12, 1, 1, color);
    }
  }
  return c;
}

// ---------------------------------------------------------------------------
// Общие силуэты: хвойные деревья, окна, двери, кирпичная кладка, гирлянды.
// ---------------------------------------------------------------------------

function pine(
  x: Ctx,
  cx: number,
  baseY: number,
  h: number,
  dark: string,
  light: string | null,
  trunk = '#3A2B20',
): void {
  R(x, cx - 1, baseY - Math.ceil(h * 0.2), 2, Math.ceil(h * 0.2), trunk);
  const top = baseY - h;
  const body = h - Math.ceil(h * 0.14);
  const tiers = 3;
  for (let t = 0; t < tiers; t++) {
    const tierTop = Math.round(top + t * body * 0.27);
    const tierH = Math.ceil(body * 0.34) + 2;
    const maxW = Math.round(h * 0.26 + t * h * 0.13);
    for (let row = 0; row < tierH; row++) {
      const yy = tierTop + row;
      if (yy >= baseY - 3) break;
      const ww = 2 + Math.floor(((row + 1) / tierH) * maxW);
      const left = Math.round(cx - ww / 2);
      R(x, left, yy, ww, 1, dark);
      if (light) {
        R(x, left, yy, Math.max(1, Math.floor(ww * 0.28)), 1, light);
        if (row === tierH - 1) R(x, left + Math.floor(ww * 0.55), yy - 1, Math.max(1, Math.floor(ww * 0.35)), 1, light);
      }
    }
  }
}

const GLYPHS: Record<string, readonly string[]> = {
  П: ['111', '101', '101', '101', '101'],
  О: ['111', '101', '101', '101', '111'],
  Ч: ['101', '101', '111', '001', '001'],
  Т: ['111', '010', '010', '010', '010'],
  А: ['010', '101', '111', '101', '101'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
};

function pixelText(x: Ctx, text: string, px: number, py: number, scale: number, color: string): void {
  let cx = px;
  for (const ch of text) {
    const glyph = GLYPHS[ch];
    if (glyph) {
      for (let r = 0; r < glyph.length; r++) {
        for (let k = 0; k < glyph[r].length; k++) {
          if (glyph[r][k] === '1') R(x, cx + k * scale, py + r * scale, scale, scale, color);
        }
      }
    }
    cx += 4 * scale;
  }
}

/** Кирпичная кладка: горизонтальные швы и короткие вертикальные стыки. */
function brickFill(
  x: Ctx,
  x0: number,
  y0: number,
  w: number,
  h: number,
  base: string,
  line: string,
  light?: string,
): void {
  R(x, x0, y0, w, h, base);
  const rnd = mulberry32(x0 * 13 + y0 + 5);
  let row = 0;
  for (let yy = y0 + 5; yy < y0 + h; yy += 6) {
    R(x, x0, yy, w, 1, line);
    for (let bx = x0 + (row % 2 ? 5 : 0); bx < x0 + w; bx += 11) {
      R(x, bx, yy - 4, 1, 4, line);
      if (light && rnd() < 0.35) R(x, bx + 3, yy - 3, 4, 1, light);
    }
    row++;
  }
}

function windowBox(
  x: Ctx,
  wx: number,
  wy: number,
  w: number,
  h: number,
  lit: boolean,
  flowers = false,
): void {
  const frame = '#2B2A25';
  R(x, wx - 2, wy - 2, w + 4, h + 4, frame);
  if (lit) {
    R(x, wx, wy, w, h, '#D9A55A');
    R(x, wx, wy, w, 3, '#ECC77B');
    R(x, wx + 1, wy + 3, 3, 3, '#F6DA95');
    R(x, wx + w - 5, wy + h - 3, 4, 2, '#C48B3D');
  } else {
    R(x, wx, wy, w, h, '#4F6270');
    R(x, wx + 1, wy + 1, Math.floor(w / 2) - 1, 1, '#71848F');
    R(x, wx + 1, wy + 2, 1, Math.floor(h / 2) - 1, '#71848F');
    R(x, wx + Math.floor(w / 2) + 1, wy + Math.floor(h / 2) + 1, 2, 1, '#3F5261');
  }
  R(x, wx + Math.floor(w / 2), wy, 1, h, frame);
  R(x, wx, wy + Math.floor(h / 2), w, 1, frame);
  R(x, wx - 3, wy + h + 2, w + 6, 2, frame);
  R(x, wx - 2, wy + h + 2, w + 4, 1, '#8A7760');
  if (flowers) {
    R(x, wx - 1, wy + h + 4, w + 2, 4, '#3B2C21');
    R(x, wx, wy + h + 4, w, 1, '#6D4E34');
    const petals = ['#B5482E', '#E3B055', '#D9CBB4', '#C46A44'];
    for (let i = 0; i < 5; i++) {
      R(x, wx + ((i * 3 + 1) % Math.max(1, w - 1)), wy + h + 3, 2, 2, petals[(i + wx) % petals.length]);
      if (i % 2 === 0) R(x, wx + ((i * 3 + 2) % Math.max(1, w - 1)), wy + h + 5, 1, 2, '#3E6A50');
    }
  }
}

function door(
  x: Ctx,
  dx: number,
  baseY: number,
  h: number,
  color: string,
  dark: string,
  withWindow = true,
): void {
  const w = 12;
  const top = baseY - h;
  R(x, dx - 2, top - 2, w + 4, h + 2, '#25231F');
  R(x, dx, top, w, h, color);
  R(x, dx + 1, top + 1, w - 2, 2, dark);
  R(x, dx + w - 3, top + 2, 1, h - 4, dark);
  R(x, dx + 2, top + 3, 1, h - 10, dark);
  R(x, dx + 2, top + Math.floor(h * 0.52), w - 4, 1, dark);
  R(x, dx + 2, top + h - 7, w - 4, 1, dark);
  if (withWindow) {
    R(x, dx + 3, top + 5, w - 6, 7, '#25231F');
    R(x, dx + 4, top + 6, w - 8, 5, '#DCA95D');
    R(x, dx + 4, top + 6, w - 8, 1, '#F1CC82');
    R(x, dx + 3, top + Math.floor(h * 0.52), 1, 7, '#25231F');
    R(x, dx + w - 4, top + Math.floor(h * 0.52), 1, 7, '#25231F');
  }
  R(x, dx + w - 4, top + Math.floor(h * 0.62), 2, 2, '#E3B055');
  R(x, dx - 3, baseY - 1, w + 6, 3, '#3D3A33');
  R(x, dx - 2, baseY - 1, w + 4, 1, '#82705A');
}

/** Первая строка ската, которую пересекает вертикаль трубы. */
function roofSurfaceY(eave: number, roofH: number, hx: number, hw: number, px: number): number {
  for (let i = 0; i < roofH; i++) {
    const inset = Math.round((1 - (i + 1) / roofH) * ((hw + 6) / 2));
    const left = hx - 3 + inset;
    if (px >= left && px < left + hw + 6 - inset * 2) return eave - roofH + i;
  }
  return eave;
}

/**
 * Кирпичная труба на скате.  Низ доведён до фактической поверхности крыши,
 * а не до условного «дна трубы»: поэтому она нигде не парит.
 */
function roofChimney(
  x: Ctx, hx: number, hw: number, eave: number, roofH: number,
  chx: number, topY: number, w: number, tone: string, light: string, cap: string,
): void {
  const bottom = roofSurfaceY(eave, roofH, hx, hw, chx + Math.floor(w / 2)) + 2;
  R(x, chx, topY, w, Math.max(3, bottom - topY), tone);
  R(x, chx, topY, 2, Math.max(3, bottom - topY), light);
  R(x, chx - 2, topY - 2, w + 4, 3, cap);
}

function bunting(x: Ctx, ax: number, ay: number, bx: number, by: number, sag: number): void {
  const midY = (ay + by) / 2 + sag;
  const yAt = (px: number): number => {
    const t = (px - ax) / (bx - ax);
    return Math.round((1 - t) * (1 - t) * ay + 2 * (1 - t) * t * midY + t * t * by);
  };
  let prev = yAt(ax);
  for (let px = ax; px <= bx; px++) {
    const py = yAt(px);
    R(x, px, py, 1, Math.max(1, py - prev + 1), '#3B362E');
    prev = py;
  }
  const colors = ['#B5482E', '#E6DBC6', '#C48B2C', '#6E7F8F', '#2E5B4E'];
  let i = 0;
  for (let px = ax + 12; px < bx - 10; px += 17) {
    const py = yAt(px) + 1;
    const col = colors[i++ % colors.length];
    R(x, px, py, 7, 3, col);
    R(x, px + 1, py + 3, 5, 2, col);
    R(x, px + 2, py + 5, 3, 2, col);
    R(x, px + 3, py + 7, 1, 2, col);
    R(x, px + 1, py, 2, 1, 'rgba(242,234,219,0.4)');
  }
}

function lamp(x: Ctx, cx: number, baseY: number): void {
  const iron = '#2C312E';
  R(x, cx - 2, baseY - 8, 5, 8, iron);
  R(x, cx - 1, baseY - 7, 3, 1, '#4C5149');
  R(x, cx, 102, 2, baseY - 102, iron);
  R(x, cx - 1, 112, 4, 2, iron);
  R(x, cx - 1, 150, 4, 1, iron);
  // Кронштейн и фонарь.
  R(x, cx - 7, 99, 15, 2, iron);
  R(x, cx - 8, 101, 9, 2, iron);
  R(x, cx - 6, 103, 10, 2, '#3C3A30');
  R(x, cx - 5, 105, 8, 11, '#272822');
  R(x, cx - 4, 106, 6, 9, '#E8B85F');
  R(x, cx - 3, 107, 3, 6, '#F8DB94');
  R(x, cx - 1, 106, 1, 9, '#3C3A30');
  R(x, cx - 5, 112, 8, 1, '#3C3A30');
  R(x, cx - 2, 116, 2, 2, '#272822');
  // Тёплые точки-искры вокруг фонаря, без градиента.
  const glow = '#C9A15C';
  for (const [dx, dy] of [
    [-11, 108],
    [9, 106],
    [11, 114],
    [-8, 119],
    [6, 121],
    [-13, 115],
    [13, 109],
    [-6, 124],
    [4, 126],
    [-2, 119],
  ]) {
    R(x, cx + dx, dy, 1, 1, glow);
  }
}

// ---------------------------------------------------------------------------
// Дальний и средний планы (параллакс).
// ---------------------------------------------------------------------------

interface FarPalette {
  wall: string; wallDark: string; wallLight: string; roof: string; roofLight: string;
  frame: string; dark: string; lit: string; back: string; tree: string; treeMid: string; treeTrunk: string;
}

const FAR_PALETTES: Record<LevelTheme, FarPalette> = {
  street: {
    wall: '#374B60', wallDark: '#2E4155', wallLight: '#40566B', roof: '#2A3D50', roofLight: '#3D5267',
    frame: '#27394C', dark: '#6F8192', lit: '#C9A36C', back: '#26384B',
    tree: '#273B4E', treeMid: '#374D60', treeTrunk: '#2A3D50',
  },
  rooftops: {
    wall: '#4D405E', wallDark: '#393248', wallLight: '#68556F', roof: '#302B43', roofLight: '#60475E',
    frame: '#2D2940', dark: '#766986', lit: '#E5B26D', back: '#342F48',
    tree: '#2B3046', treeMid: '#42475F', treeTrunk: '#302D43',
  },
  square: {
    wall: '#655474', wallDark: '#4C4562', wallLight: '#806985', roof: '#4B3854', roofLight: '#75516B',
    frame: '#403A54', dark: '#8C7992', lit: '#F1C47D', back: '#49425D',
    tree: '#3B435E', treeMid: '#53617B', treeTrunk: '#403D54',
  },
};

interface MidPalette {
  walls: readonly [string, string, string]; roofs: readonly [string, string, string];
  back: string; frame: string; dark: string; lit: string; litHi: string; trim: string;
  tree: string; treeMid: string; trunk: string;
}

const MID_PALETTES: Record<LevelTheme, MidPalette> = {
  street: {
    walls: ['#3F505D', '#46535C', '#4C4B4A'], roofs: ['#6A3E33', '#583D35', '#3F4C56'],
    back: '#263640', frame: '#283138', dark: '#56646F', lit: '#D3A35C', litHi: '#EBC481', trim: '#2C3540',
    tree: '#24433F', treeMid: '#31564D', trunk: '#3B2C21',
  },
  rooftops: {
    walls: ['#3B344B', '#443951', '#4B3D54'], roofs: ['#683F53', '#593A50', '#4D425B'],
    back: '#302D43', frame: '#29263A', dark: '#615D79', lit: '#E4AE6C', litHi: '#F3CB8D', trim: '#2B263C',
    tree: '#293548', treeMid: '#3B4D5B', trunk: '#382D3B',
  },
  square: {
    walls: ['#4B4661', '#565069', '#62556E'], roofs: ['#7C4A52', '#6B4253', '#5D4862'],
    back: '#413D55', frame: '#383348', dark: '#716D89', lit: '#EBB76F', litHi: '#F8D596', trim: '#40364D',
    tree: '#344657', treeMid: '#496478', trunk: '#413746',
  },
};

function buildFar(theme: LevelTheme): HTMLCanvasElement {
  const W = 620;
  const { c, x } = makeLayer(W, VIEW.h);
  const rnd = mulberry32(7);
  const base = 174;
  const p = FAR_PALETTES[theme];

  // Волнистая линия далёкого бора: ступеньки из плоских силуэтов.
  for (let px = -10; px < W + 10; px += 9) {
    const hgt = 38 + Math.round(14 * Math.sin(px * 0.021) + 8 * Math.sin(px * 0.07 + 1.3));
    for (let row = 0; row < hgt; row++) {
      const ww = Math.max(2, Math.round((row / hgt) * 18));
      if ((px + row * 3) % 11 < 2) R(x, px, base - hgt + row, ww - (row < 3 ? 4 : 0), 1, p.wallDark);
    }
  }
  for (let px = -14; px < W + 20; px += 27) {
    const hgt = 30 + Math.round(rnd() * 28);
    pine(x, px, base - 24, hgt, p.wallDark, p.wall, p.wallDark);
  }
  // Однотонная лесная подложка закрывает просветы между домами: сквозь
  // крыши не должно просвечивать небо или чужой силуэт.
  R(x, 0, 136, W, VIEW.h - 136, p.back);

  // Дома: прямоугольные стены, ступенчатые крыши, редкие тёплые окна.
  let cx = -14;
  while (cx < W + 10) {
    const w = 22 + Math.floor(rnd() * 28);
    const wallH = 16 + Math.floor(rnd() * 26);
    const roofH = 7 + Math.floor(rnd() * 10);
    const top = base - wallH;
    R(x, cx, top, w, wallH, cx % 3 === 0 ? p.wall : p.wallDark);
    R(x, cx + 1, top, Math.max(1, w - 2), 1, p.wallLight);
    if (rnd() < 0.45) {
      const chx = cx + 4 + Math.floor(rnd() * Math.max(1, w - 12));
      // Труба опускается до линии стены, поэтому не парит над скатом.
      R(x, chx, top - roofH - 6, 3, roofH + 6, p.roof);
      R(x, chx - 1, top - roofH - 7, 5, 1, p.roofLight);
    }
    for (let i = 0; i < roofH; i++) {
      const inset = Math.round((1 - (i + 1) / roofH) * ((w + 4) / 2));
      R(x, cx - 2 + inset, top - roofH + i, w + 4 - inset * 2, 1, p.roof);
    }
    if (rnd() < 0.85) {
      const count = 1 + Math.floor(rnd() * 2);
      for (let k = 0; k < count; k++) {
        const wx = cx + 4 + Math.floor(rnd() * Math.max(1, w - 12));
        const wy = top + 5 + Math.floor(rnd() * Math.max(1, wallH - 14));
        R(x, wx - 1, wy - 1, 4, 5, p.frame);
        R(x, wx, wy, 2, 3, rnd() < 0.55 ? p.lit : p.dark);
      }
    }
    cx += w + 2 + Math.floor(rnd() * 6);
  }

  const tx = 252;
  if (theme === 'rooftops') {
    // Для крыш — водонапорная башня на ножках, а не городская колокольня.
    R(x, tx - 9, 142, 4, 32, p.roof);
    R(x, tx + 23, 142, 4, 32, p.roof);
    R(x, tx - 6, 151, 30, 2, p.roofLight);
    R(x, tx - 2, 160, 22, 2, p.roof);
    R(x, tx - 12, 112, 42, 31, p.wall);
    R(x, tx - 10, 116, 38, 23, p.wallLight);
    for (let bx = tx - 7; bx < tx + 27; bx += 8) R(x, bx, 116, 2, 23, p.wall);
    R(x, tx - 12, 124, 42, 2, p.roof);
    for (let i = 0; i < 11; i++) {
      const inset = Math.floor((i * 18) / 11);
      R(x, tx - 14 + inset, 112 - 11 + i, 46 - inset * 2, 1, i % 3 === 0 ? p.roofLight : p.roof);
    }
    R(x, tx + 7, 88, 4, 13, p.roof);
    R(x, tx + 5, 86, 8, 3, p.roofLight);
  } else {
    // Колокольня с часами: акцент улицы и праздничной площади.
    const clock = theme === 'square' ? '#F3D39A' : '#E0BC7F';
    R(x, tx, 102, 18, base - 102, p.wall);
    R(x, tx, 102, 3, base - 102, p.wallLight);
    R(x, tx + 15, 102, 3, base - 102, p.wallDark);
    for (let i = 0; i < 30; i++) {
      // Шпиль расширяется книзу: вершина узкая, основание — по ширине башни.
      const ww = Math.max(2, 2 + Math.floor((i * 16) / 29));
      R(x, tx + Math.floor((18 - ww) / 2), 102 - 30 + i, ww, 1, p.roof);
    }
    R(x, tx + 8, 68, 2, 8, p.roof);
    R(x, tx + 5, 77, 8, 1, p.roof);
    R(x, tx + 3, 109, 12, 12, p.wallDark);
    R(x, tx + 4, 110, 10, 10, p.lit);
    R(x, tx + 5, 111, 8, 8, clock);
    R(x, tx + 9, 112, 2, 4, p.wallDark);
    R(x, tx + 8, 114, 4, 2, p.wallDark);
    R(x, tx + 5, 124, 3, 9, p.wallDark);
    R(x, tx + 10, 124, 3, 9, p.wallDark);
    for (let k = 0; k < 3; k++) {
      R(x, tx + 7, 134 + k * 10, 4, 6, p.wallDark);
      R(x, tx + 8, 135 + k * 10, 2, 4, k === 1 ? p.lit : p.dark);
    }
  }

  // Периметр из хвойных деревьев поверх подложки и домов.
  for (let px = 24; px < W; px += 41) {
    const hgt = 28 + Math.floor(rnd() * 28);
    pine(x, px + Math.floor(rnd() * 12), base, hgt, p.tree, p.treeMid, p.tree);
  }
  return c;
}

/** Ширина среднего плана с запасом под максимальный параллакс темы. */
function midLayerWidth(level: LevelDef): number {
  return VIEW.w + Math.ceil(Math.max(0, level.width - VIEW.w) * 0.42) + 12;
}

function buildMid(theme: LevelTheme, W: number): HTMLCanvasElement {
  const { c, x } = makeLayer(W, VIEW.h);
  const rnd = mulberry32(19);
  const base = 178;
  const p = MID_PALETTES[theme];
  // Сплошная тень за домами: никаких просветов до неба и дальнего слоя.
  R(x, 0, 124, W, VIEW.h - 124, p.back);

  // Дальний ряд среднего плана: сплошные крыши.
  let cx = -16;
  while (cx < W + 10) {
    const w = 36 + Math.floor(rnd() * 26);
    const wallH = 26 + Math.floor(rnd() * 22);
    const roofH = 8 + Math.floor(rnd() * 7);
    const top = base - wallH;
    const wall = p.walls[Math.floor(rnd() * 3)];
    const roof = p.roofs[Math.floor(rnd() * 3)];
    R(x, cx, top, w, wallH + 14, wall);
    if (rnd() < 0.35) {
      const chx = cx + 5 + Math.floor(rnd() * Math.max(1, w - 12));
      R(x, chx, top - roofH - 8, 4, roofH + 8, p.frame);
      R(x, chx - 1, top - roofH - 9, 6, 2, p.dark);
    }
    for (let i = 0; i < roofH; i++) {
      const inset = Math.round((1 - (i + 1) / roofH) * ((w + 6) / 2));
      R(x, cx - 3 + inset, top - roofH + i, w + 6 - inset * 2, 1, roof);
    }
    R(x, cx, top, w, 1, p.trim);
    // Окна: тёплые и погасшие вперемешку.
    for (let wy = top + 7; wy < base - 16; wy += 15) {
      for (let wx = cx + 6; wx < cx + w - 9; wx += 14) {
        const lit = rnd() < 0.45;
        R(x, wx - 1, wy - 1, 8, 10, p.frame);
        R(x, wx, wy, 6, 8, lit ? p.lit : p.dark);
        if (lit) R(x, wx, wy, 6, 2, p.litHi);
        else R(x, wx + 1, wy + 1, 2, 2, p.dark);
        R(x, wx + 3, wy, 1, 8, p.frame);
        R(x, wx, wy + 4, 6, 1, p.frame);
      }
    }
    cx += w + 2 + Math.floor(rnd() * 5);
  }
  R(x, 0, base, W, VIEW.h - base, p.back);

  // Хвои перед домами.
  for (let px = 12; px < W; px += 36 + Math.floor(rnd() * 14)) {
    const hgt = 44 + Math.floor(rnd() * 30);
    pine(x, px, base + 10, hgt, p.tree, p.treeMid, p.trunk);
  }
  return c;
}

// ---------------------------------------------------------------------------
// Основной слой улицы: дома, фонари, земля, платформы.
// ---------------------------------------------------------------------------

function buildStreetWorld(level: LevelDef): HTMLCanvasElement {
  const { c, x } = makeLayer(level.width, VIEW.h);
  const rnd = mulberry32(97);

  // Заборы в промежутках между домами (за домами их перекроет кирпич).
  const fence = (x0: number, x1: number, hgt = 17): void => {
    const topY = 176 - hgt;
    R(x, x0, topY + 4, x1 - x0, 1, '#5A4330');
    R(x, x0, topY + 9, x1 - x0, 1, '#5A4330');
    for (let px = x0 + 2; px < x1 - 2; px += 9) {
      R(x, px, topY, 2, hgt, '#463326');
      R(x, px, topY, 1, hgt, '#6B4E35');
      R(x, px, topY - 1, 2, 1, '#463326');
    }
  };
  fence(206, 288, 17);
  fence(690, 782, 15);
  fence(994, 1010, 16);

  // Дальние хвои в разрывах улицы.
  pine(x, 238, 176, 68, '#1F4039', '#2D5148', '#3B2B1F');
  pine(x, 268, 176, 48, '#23463D', '#31584C', '#3B2B1F');
  pine(x, 764, 176, 54, '#1F4039', '#2D5148', '#3B2B1F');
  pine(x, 700, 176, 34, '#23463D', '#31584C', '#3B2B1F');
  pine(x, 1000, 176, 50, '#1F4039', '#2D5148', '#3B2B1F');

  // --- Дом 1: пыльно-синий, тёмная черепица (x 2..88, карниз 118) ---
  brickFill(x, 2, 118, 86, 58, '#566A7B', '#445768', '#677B8A');
  {
    const eave = 118;
    const hgt = 18;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((86 + 6) / 2));
      const rx = 2 - 3 + inset;
      const rw = 86 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#7C3B2C');
      if (i % 4 === 2) for (let px = rx + ((i * 5) % 9); px < rx + rw - 2; px += 11) R(x, px, eave - hgt + i, 3, 1, '#602D21');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#99523A');
    }
    roofChimney(x, 2, 86, eave, hgt, 66, 85, 9, '#6B3A2C', '#7D4735', '#432A21');
    R(x, 0, 117, 90, 2, '#33261F');
    windowBox(x, 16, 128, 10, 12, false, true);
    windowBox(x, 56, 128, 10, 12, true);
    door(x, 34, 176, 21, '#2C4F45', '#1D3A32');
  }

  // --- Дом 2: кирпичный, широкий, два ряда окон (x 92..210, карниз 104) ---
  brickFill(x, 92, 104, 118, 72, '#7B4433', '#643528', '#935641');
  {
    const eave = 104;
    const hgt = 20;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((118 + 6) / 2));
      const rx = 92 - 3 + inset;
      const rw = 118 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#3F4A53');
      if (i % 4 === 1) for (let px = rx + ((i * 7) % 11); px < rx + rw - 3; px += 12) R(x, px, eave - hgt + i, 4, 1, '#2F3A43');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#586771');
    }
    roofChimney(x, 92, 118, eave, hgt, 184, 68, 9, '#5B3528', '#724634', '#3F2A22');
    R(x, 88, 103, 126, 2, '#2C2622');
    windowBox(x, 106, 120, 10, 12, true, true);
    windowBox(x, 136, 120, 10, 12, false);
    windowBox(x, 136, 144, 10, 12, true);
    door(x, 104, 176, 22, '#8B3E2C', '#64291D');
  }

  // --- Дом 3: охра, тёмная крыша (x 288..382, карниз 114) ---
  brickFill(x, 288, 114, 94, 62, '#8B6C39', '#775A2D', '#A18048');
  {
    const eave = 114;
    const hgt = 18;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((94 + 6) / 2));
      const rx = 288 - 3 + inset;
      const rw = 94 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#6E3527');
      if (i % 4 === 0) for (let px = rx + ((i * 3) % 10); px < rx + rw - 3; px += 10) R(x, px, eave - hgt + i, 3, 1, '#55281D');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#8C4C35');
    }
    roofChimney(x, 288, 94, eave, hgt, 362, 85, 8, '#5A3F2E', '#71513C', '#3C2B20');
    R(x, 285, 113, 100, 2, '#2C2520');
    windowBox(x, 322, 124, 10, 12, true, true);
    windowBox(x, 350, 124, 10, 12, false);
    windowBox(x, 322, 146, 10, 12, false);
    windowBox(x, 350, 146, 10, 12, true);
    door(x, 300, 176, 22, '#2D5147', '#1D3A33');
  }

  // --- Дом 4: лавка с тентом (x 386..490, карниз 110) ---
  brickFill(x, 386, 110, 104, 66, '#4E6275', '#3E5264', '#607588');
  {
    const eave = 110;
    const hgt = 19;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((104 + 6) / 2));
      const rx = 386 - 3 + inset;
      const rw = 104 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#7C3B2C');
      if (i % 4 === 3) for (let px = rx + ((i * 5) % 10); px < rx + rw - 3; px += 12) R(x, px, eave - hgt + i, 3, 1, '#5F2D21');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#9C553D');
    }
    roofChimney(x, 386, 104, eave, hgt, 470, 80, 8, '#5B3B2D', '#734D3A', '#3E2A21');
    R(x, 383, 109, 110, 2, '#2C2622');
    windowBox(x, 406, 117, 10, 12, true);
    windowBox(x, 432, 117, 10, 12, false);
    windowBox(x, 458, 117, 10, 12, false, true);
    door(x, 472, 176, 23, '#2B4F44', '#1C3A32');
    // Витрина под тентом: тёплое окно с полками и товарами.
    R(x, 406, 145, 58, 29, '#26231F');
    R(x, 407, 146, 56, 27, '#D7A55A');
    R(x, 407, 146, 56, 4, '#EDC77E');
    R(x, 407, 168, 56, 5, '#B98244');
    for (const sy of [154, 161, 167]) R(x, 408, sy, 54, 1, '#8A5C2E');
    const goods = ['#B5482E', '#2E5B4E', '#E6DBC6', '#C48B2C', '#6E7F8F'];
    for (const sy of [154, 161, 167]) {
      for (let px = 410; px < 460; px += 6) {
        if (rnd() < 0.78) {
          const gh = 2 + Math.floor(rnd() * 3);
          const col = goods[Math.floor(rnd() * goods.length)];
          R(x, px, sy - gh, 3, gh, col);
          R(x, px, sy - gh, 1, gh, 'rgba(255,255,255,0.18)');
        }
      }
    }
    R(x, 424, 146, 2, 27, '#26231F');
    R(x, 448, 146, 2, 27, '#26231F');
    R(x, 404, 174, 62, 2, '#26231F');
  }

  // --- Дом 5: кирпич, крыша-пыльник (x 494..592, карниз 120) ---
  brickFill(x, 494, 120, 98, 56, '#744534', '#5E3628', '#8A5744');
  {
    const eave = 120;
    const hgt = 16;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((98 + 6) / 2));
      const rx = 494 - 3 + inset;
      const rw = 98 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#3C4951');
      if (i % 4 === 2) for (let px = rx + ((i * 5) % 9); px < rx + rw - 3; px += 11) R(x, px, eave - hgt + i, 3, 1, '#2C3740');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#56656F');
    }
    roofChimney(x, 494, 98, eave, hgt, 566, 94, 8, '#5B3B2D', '#734D3A', '#3E2A21');
    R(x, 491, 119, 104, 2, '#2C2622');
    windowBox(x, 506, 130, 10, 12, true, true);
    windowBox(x, 528, 130, 10, 12, false);
    windowBox(x, 550, 130, 10, 12, true);
    door(x, 566, 176, 22, '#2C4F45', '#1D3A32');
  }

  // --- Дом 6: пыльно-синий (x 602..690, карниз 116) ---
  brickFill(x, 602, 116, 88, 60, '#526576', '#405365', '#64788A');
  {
    const eave = 116;
    const hgt = 18;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((88 + 6) / 2));
      const rx = 602 - 3 + inset;
      const rw = 88 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#7A3A2B');
      if (i % 4 === 1) for (let px = rx + ((i * 7) % 10); px < rx + rw - 3; px += 11) R(x, px, eave - hgt + i, 3, 1, '#5E2B1F');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#98523B');
    }
    roofChimney(x, 602, 88, eave, hgt, 668, 85, 8, '#5B3B2D', '#734D3A', '#3E2A21');
    R(x, 599, 115, 94, 2, '#2C2622');
    windowBox(x, 616, 126, 10, 12, true);
    windowBox(x, 640, 126, 10, 12, false, true);
    windowBox(x, 664, 126, 10, 12, true);
    windowBox(x, 640, 147, 10, 12, false);
    door(x, 616, 176, 22, '#8B3E2C', '#64291D');
  }

  // --- Дом 7: высокий кирпичный (x 780..898, карниз 102) ---
  brickFill(x, 780, 102, 118, 74, '#7F4634', '#663729', '#965A45');
  {
    const eave = 102;
    const hgt = 21;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((118 + 6) / 2));
      const rx = 780 - 3 + inset;
      const rw = 118 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#3D4A52');
      if (i % 4 === 0) for (let px = rx + ((i * 5) % 11); px < rx + rw - 4; px += 12) R(x, px, eave - hgt + i, 4, 1, '#2E3A42');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#5B6A75');
    }
    roofChimney(x, 780, 118, eave, hgt, 858, 64, 9, '#5B3528', '#724634', '#3F2A22');
    R(x, 776, 101, 126, 2, '#2C2622');
    windowBox(x, 792, 112, 10, 12, true);
    windowBox(x, 818, 112, 10, 12, false, true);
    windowBox(x, 878, 112, 10, 12, true);
    windowBox(x, 818, 136, 10, 12, false);
    windowBox(x, 878, 136, 10, 12, true);
    door(x, 792, 176, 22, '#2C4F45', '#1D3A32');
  }

  // --- Дом 8: охра, невысокий (x 902..1002, карниз 118) ---
  brickFill(x, 902, 118, 100, 58, '#8C6D3A', '#76592D', '#A18149');
  {
    const eave = 118;
    const hgt = 17;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((100 + 6) / 2));
      const rx = 902 - 3 + inset;
      const rw = 100 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#6F3426');
      if (i % 4 === 2) for (let px = rx + ((i * 3) % 10); px < rx + rw - 3; px += 10) R(x, px, eave - hgt + i, 3, 1, '#54261C');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#8B4C37');
    }
    roofChimney(x, 902, 100, eave, hgt, 930, 91, 8, '#5A3F2E', '#71513C', '#3C2B20');
    R(x, 899, 117, 106, 2, '#2C2520');
    windowBox(x, 964, 128, 10, 12, true);
    door(x, 976, 176, 22, '#2C4F45', '#1D3A32');
  }

  // --- Дом 9: почта (x 1004..1150, карниз 96) ---
  brickFill(x, 1004, 96, 146, 80, '#53677A', '#42566A', '#687C8D');
  {
    const eave = 96;
    const hgt = 22;
    for (let i = 0; i < hgt; i++) {
      const inset = Math.round((1 - (i + 1) / hgt) * ((146 + 6) / 2));
      const rx = 1004 - 3 + inset;
      const rw = 146 + 6 - inset * 2;
      R(x, rx, eave - hgt + i, rw, 1, '#7B3A2B');
      if (i % 4 === 1) for (let px = rx + ((i * 7) % 12); px < rx + rw - 4; px += 13) R(x, px, eave - hgt + i, 4, 1, '#5F2B20');
      if (i === 0) R(x, rx + 2, eave - hgt, rw - 4, 1, '#9C543D');
    }
    roofChimney(x, 1004, 146, eave, hgt, 1020, 58, 10, '#5B3528', '#724634', '#3F2A22');
    R(x, 1000, 95, 154, 2, '#2C2622');
    // Окна первого и второго ряда.
    windowBox(x, 1014, 124, 10, 12, true);
    windowBox(x, 1036, 124, 10, 12, false);
    windowBox(x, 1118, 124, 10, 12, true);
    windowBox(x, 1140, 124, 10, 12, false, true);
    windowBox(x, 1014, 149, 10, 12, true, true);
    windowBox(x, 1036, 149, 10, 12, false);
    windowBox(x, 1120, 149, 10, 12, false);
    // Вывеска «ПОЧТА»: деревянная рама и пиксельные буквы 3x5.
    R(x, 1038, 101, 64, 17, '#23231F');
    R(x, 1040, 103, 60, 13, '#E8DCC5');
    R(x, 1040, 103, 60, 1, '#F6EFDD');
    R(x, 1040, 115, 60, 1, '#BBAE95');
    pixelText(x, 'ПОЧТА', 1051, 105, 2, '#1F2723');
    R(x, 1046, 101, 3, 4, '#6D5B45');
    R(x, 1091, 101, 3, 4, '#6D5B45');
    // Двустворчатая дверь.
    R(x, 1048, 146, 28, 32, '#23231F');
    R(x, 1050, 148, 24, 28, '#274B40');
    R(x, 1061, 148, 2, 28, '#15251F');
    R(x, 1052, 152, 8, 9, '#1F2E28');
    R(x, 1053, 153, 6, 7, '#DCA95D');
    R(x, 1053, 153, 6, 1, '#F0CA80');
    R(x, 1053, 156, 6, 1, '#1F2E28');
    R(x, 1056, 153, 1, 7, '#1F2E28');
    R(x, 1064, 152, 8, 9, '#1F2E28');
    R(x, 1065, 153, 6, 7, '#DCA95D');
    R(x, 1065, 153, 6, 1, '#F0CA80');
    R(x, 1065, 156, 6, 1, '#1F2E28');
    R(x, 1068, 153, 1, 7, '#1F2E28');
    R(x, 1054, 163, 6, 1, '#1C3A32');
    R(x, 1064, 163, 6, 1, '#1C3A32');
    R(x, 1058, 162, 2, 2, '#E3B055');
    R(x, 1064, 162, 2, 2, '#E3B055');
    R(x, 1050, 172, 24, 2, '#BBA474');
    R(x, 1048, 174, 28, 3, '#3D3A33');
    R(x, 1050, 174, 24, 1, '#87755D');
  }

  // Гирлянды привязаны к верхушкам труб: концы не висят в воздухе.
  bunting(x, 70, 84, 188, 67, 9);
  bunting(x, 366, 84, 474, 79, 8);
  bunting(x, 570, 93, 672, 84, 8);
  bunting(x, 862, 63, 934, 90, 8);

  // Уличные фонари.
  lamp(x, 380, 176);
  lamp(x, 638, 176);
  lamp(x, 792, 176);
  lamp(x, 1018, 176);

  // Земля и набережная.
  const drawGround = (gx: number, gw: number): void => {
    const by = 176;
    R(x, gx, by, gw, 1, '#D9C291');
    R(x, gx, by + 1, gw, 1, '#A98F68');
    R(x, gx, by + 2, gw, 2, '#6F5E4C');
    R(x, gx, by + 4, gw, VIEW.h - by - 4, '#463C33');
    const r = mulberry32(gx * 7 + 13);
    let row = 0;
    for (let yy = by + 5; yy < VIEW.h; yy += 7, row++) {
      for (let bx = gx - (row % 2) * 8; bx < gx + gw; bx += 16) {
        const sx = Math.max(bx, gx);
        const ex = Math.min(bx + 14, gx + gw);
        if (ex - sx < 2) continue;
        const col = r() < 0.34 ? '#6B5A47' : '#5E5041';
        R(x, sx, yy, ex - sx, 5, col);
        R(x, sx, yy, ex - sx, 1, '#7E6C56');
        if (r() < 0.45) R(x, sx + 2, yy + 3, Math.max(1, ex - sx - 5), 1, '#4C4035');
      }
    }
    R(x, gx, 208, gw, VIEW.h - 208, '#3A322B');
    for (let i = 0; i < Math.floor(gw / 17); i++) {
      const mx = gx + 3 + Math.floor(r() * Math.max(1, gw - 11));
      const mw = 2 + Math.floor(r() * 4);
      R(x, mx, by, mw, 1, '#3D6B57');
      if (r() < 0.6) R(x, mx + 1, by + 1, Math.max(1, mw - 2), 1, '#2E5B4E');
      if (r() < 0.45) R(x, mx + mw, by - 1, 1, 1, '#4E7C66');
      if (r() < 0.3) R(x, mx - 1, by - 1, 1, 1, '#4E7C66');
    }
  };
  for (const s of level.solids) {
    if (s.kind === 'ground') drawGround(s.x, s.w);
  }

  // Тёмная толща воды: динамика рисует поверх волны и блики.
  for (const w of level.water) {
    R(x, w.x, w.y, w.w, VIEW.h - w.y, '#2B4C5E');
    R(x, w.x, w.y, w.w, 3, '#1F3544');
    R(x, w.x, w.y + 3, 1, VIEW.h - w.y - 3, '#1A2C38');
    R(x, w.x + w.w - 1, w.y + 3, 1, VIEW.h - w.y - 3, '#1A2C38');
  }
  // Столбики у кромки воды.
  for (const w of level.water) {
    for (const px of [w.x - 4, w.x + w.w + 1]) {
      R(x, px, 167, 3, 9, '#33271F');
      R(x, px, 168, 3, 2, '#C48B2C');
      R(x, px, 167, 1, 9, '#5B4632');
      R(x, px - 1, 166, 5, 2, '#33271F');
    }
  }

  // --- Платформы ---
  // Ящики у первого письма: два блока по 24 px.
  const crate = (cx: number, cy: number, cw: number, chh: number): void => {
    R(x, cx, cy, cw, chh, '#2B2119');
    R(x, cx + 1, cy + 1, cw - 2, chh - 2, '#9B7444');
    R(x, cx + 2, cy + 2, cw - 4, 2, '#BD9460');
    R(x, cx + 2, cy + chh - 4, cw - 4, 2, '#6F502F');
    for (let px = cx + 8; px < cx + cw - 1; px += 8) R(x, px, cy + 3, 1, chh - 6, '#7C5A33');
    const n = Math.min(cw, chh) - 8;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      R(x, cx + 3 + Math.round(t * (cw - 8)), cy + 4 + Math.round(t * (chh - 9)), 2, 1, '#6F502F');
    }
    R(x, cx + 2, cy + 2, 2, 2, '#E0C48C');
    R(x, cx + cw - 4, cy + chh - 4, 2, 2, '#E0C48C');
    R(x, cx + 3, cy + 3, 1, 1, '#4A3420');
    R(x, cx + cw - 5, cy + 4, 1, 1, '#4A3420');
  };
  crate(96, 152, 24, 24);
  crate(120, 152, 24, 24);
  crate(796, 156, 24, 20);

  // Камень посреди широкого канала.
  R(x, 716, 160, 32, 16, '#45392F');
  R(x, 717, 161, 30, 5, '#91806A');
  R(x, 718, 161, 8, 1, '#B3A188');
  R(x, 717, 163, 3, 2, '#6E5E4C');
  R(x, 724, 164, 10, 1, '#6E5E4C');
  R(x, 737, 162, 5, 2, '#7D6D59');
  R(x, 715, 172, 34, 2, '#5F7F86');
  R(x, 721, 174, 5, 1, '#94B0B2');
  R(x, 733, 173, 4, 1, '#94B0B2');

  // Тент лавки (односторонняя платформа 400..464, верх 136).
  {
    const ax = 400;
    const ay = 136;
    const aw = 64;
    R(x, ax - 1, ay - 1, aw + 2, 1, '#2B2620');
    for (let i = 0; i < aw; i += 8) {
      const col = (i / 8) % 2 === 0 ? '#B5482E' : '#E6DBC6';
      const dark = (i / 8) % 2 === 0 ? '#93361F' : '#C9BEA7';
      for (let row = 0; row < 6; row++) {
        const wobble = Math.round(Math.sin((i + row * 2 + ax) * 0.5) * 0.6);
        R(x, ax + i + wobble, ay + row, Math.min(8, aw - i), 1, col);
      }
      R(x, ax + i, ay + 6, Math.min(4, aw - i), 2, col);
      R(x, ax + i + 4, ay + 6, Math.min(2, aw - i - 4), 1, col);
      R(x, ax + i + 1, ay + 7, 1, 1, dark);
      R(x, ax + i, ay, Math.min(8, aw - i), 1, i % 16 === 0 ? '#DB7B54' : '#F2E7D2');
    }
    R(x, ax - 1, ay, 1, 8, '#2B2620');
    R(x, ax + aw, ay, 1, 8, '#2B2620');
    R(x, ax - 1, ay + 8, 2, 3, '#2E2A24');
    R(x, ax + aw - 1, ay + 8, 2, 3, '#2E2A24');
    R(x, ax + 1, ay + 8, 3, 1, '#2B2620');
    R(x, ax + aw - 4, ay + 8, 3, 1, '#2B2620');
  }

  // Строительные леса (верх 132) у дома 7.
  {
    const sx = 836;
    const sy = 132;
    const sw = 64;
    for (const px of [sx + 2, sx + 22, sx + 43, sx + sw - 4]) {
      R(x, px, sy, 3, 44, '#3A2D22');
      R(x, px, sy, 1, 44, '#5C4734');
      R(x, px, sy + 18, 3, 1, '#2B2119');
    }
    for (let i = 0; i < 22; i++) {
      R(x, sx + 5 + i, sy + 10 + i, 1, 1, '#4A3828');
      R(x, sx + 24 + i, sy + 32 - i, 1, 1, '#4A3828');
      R(x, sx + 46 + i, sy + 10 + Math.round(i * 0.6), 1, 1, '#4A3828');
    }
    R(x, sx, sy, sw, 7, '#2B2119');
    R(x, sx, sy + 1, sw, 5, '#A67C49');
    R(x, sx, sy + 1, sw, 1, '#CFA46B');
    for (const seam of [sx + 16, sx + 32, sx + 48]) R(x, seam, sy + 2, 1, 4, '#7B5A33');
    for (let px = sx + 4; px < sx + sw - 2; px += 12) R(x, px, sy + 4, 1, 1, '#5D4429');
    // Козырёк над люком-проходом условный, чтобы леса читались как площадка.
    R(x, sx - 2, sy + 1, 3, 4, '#D8B474');
    R(x, sx + sw - 1, sy + 1, 3, 4, '#D8B474');
  }

  // Передний план: пучки травы у кромки и мелкие цветы.
  for (let i = 0; i < 90; i++) {
    const gx = 4 + Math.floor(rnd() * (level.width - 8));
    if (level.water.some((w) => gx > w.x - 4 && gx < w.x + w.w + 4)) continue;
    R(x, gx, 175, 1, 1 + Math.floor(rnd() * 2), rnd() < 0.5 ? '#3F6A54' : '#5B7C5B');
  }
  drawPosters(x, level);
  return c;
}

// ---------------------------------------------------------------------------
// Второй район: крыши над туманным переулком. Тела домов совпадают с solids.
// ---------------------------------------------------------------------------

const ROOF_TONES: ReadonlyArray<readonly [string, string, string]> = [
  ['#40566A', '#304555', '#526A7C'],
  ['#6C453A', '#56352F', '#85594A'],
  ['#3F5B57', '#304844', '#55736B'],
  ['#6D5B46', '#584A39', '#847057'],
];

const ROOF_CHIMNEYS: ReadonlyArray<readonly [number, number]> = [
  [72, 167],
  [244, 151],
  [412, 131],
  [634, 103],
  [792, 135],
  [1098, 103],
  [1230, 135],
  [1394, 151],
];

function drawCrateAt(x: Ctx, cx: number, cy: number, cw: number, chh: number): void {
  R(x, cx, cy, cw, chh, '#2B2119');
  R(x, cx + 1, cy + 1, cw - 2, chh - 2, '#9B7444');
  R(x, cx + 2, cy + 2, cw - 4, 2, '#BD9460');
  R(x, cx + 2, cy + chh - 4, cw - 4, 2, '#6F502F');
  for (let px = cx + 8; px < cx + cw - 1; px += 8) R(x, px, cy + 3, 1, chh - 6, '#7C5A33');
  const n = Math.min(cw, chh) - 8;
  for (let i = 0; i < n; i++) {
    const t = i / Math.max(1, n - 1);
    R(x, cx + 3 + Math.round(t * (cw - 8)), cy + 4 + Math.round(t * (chh - 9)), 2, 1, '#6F502F');
  }
  R(x, cx + 2, cy + 2, 2, 2, '#E0C48C');
  R(x, cx + cw - 4, cy + chh - 4, 2, 2, '#E0C48C');
}

function drawScaffold(x: Ctx, s: OneWay, bottom: number = 204): void {
  const { x: sx, y: sy, w: sw } = s;
  for (const px of [sx + 3, sx + Math.floor(sw / 3), sx + Math.floor((sw * 2) / 3), sx + sw - 6]) {
    R(x, px, sy, 3, bottom - sy, '#3A2D22');
    R(x, px, sy, 1, bottom - sy, '#5C4734');
    R(x, px, sy + 18, 3, 1, '#2B2119');
  }
  for (let i = 0; i < Math.max(0, sw - 10); i++) {
    R(x, sx + 7 + i, sy + 10 + (i % 18), 1, 1, '#4A3828');
  }
  R(x, sx, sy, sw, 7, '#2B2119');
  R(x, sx, sy + 1, sw, 5, '#A67C49');
  R(x, sx, sy + 1, sw, 1, '#CFA46B');
  for (let seam = sx + 16; seam < sx + sw - 2; seam += 16) R(x, seam, sy + 2, 1, 4, '#7B5A33');
  R(x, sx - 2, sy + 1, 3, 4, '#D8B474');
  R(x, sx + sw - 1, sy + 1, 3, 4, '#D8B474');
}

function drawAwning(x: Ctx, s: OneWay, bottom: number = VIEW.h, green = false): void {
  const { x: ax, y: ay, w: aw } = s;
  R(x, ax - 1, ay - 1, aw + 2, 1, '#2B2620');
  for (let i = 0; i < aw; i += 8) {
    const stripe = Math.floor(i / 8) % 2 === 0;
    const col = stripe ? (green ? '#2E5B4E' : '#B5482E') : '#E6DBC6';
    const dark = stripe ? '#3F7362' : '#93361F';
    for (let row = 0; row < 6; row++) R(x, ax + i, ay + row, Math.min(8, aw - i), 1, col);
    R(x, ax + i, ay + 6, Math.min(4, aw - i), 2, col);
    R(x, ax + i + 4, ay + 6, Math.min(2, aw - i - 4), 1, col);
    R(x, ax + i + 1, ay + 7, 1, 1, dark);
    R(x, ax + i, ay, Math.min(8, aw - i), 1, stripe ? '#DB7B54' : '#F2E7D2');
  }
  R(x, ax - 1, ay, 1, 8, '#2B2620');
  R(x, ax + aw, ay, 1, 8, '#2B2620');
  R(x, ax - 1, ay + 8, 2, 3, '#2E2A24');
  R(x, ax + aw - 1, ay + 8, 2, 3, '#2E2A24');
  // Стойки навеса доходят до той поверхности, над которой он установлен.
  for (const px of [ax + 3, ax + aw - 5]) {
    R(x, px, ay + 8, 2, Math.max(1, bottom - ay - 8), '#3A2D22');
    R(x, px, ay + 8, 1, Math.max(1, bottom - ay - 8), '#5C4734');
  }
}

function drawLooseOneWay(x: Ctx, s: OneWay, bottom: number = VIEW.h): void {
  if (s.kind === 'scaffold') {
    drawScaffold(x, s, bottom);
  } else if (s.kind === 'roof') {
    R(x, s.x - 2, s.y, s.w + 4, 8, '#2B201B');
    R(x, s.x - 2, s.y + 1, s.w + 4, 5, '#8C4935');
    R(x, s.x - 1, s.y + 1, s.w + 2, 1, '#C07A56');
    for (let px = s.x + 3; px < s.x + s.w - 3; px += 7) R(x, px, s.y + 3, 4, 3, '#6D3428');
    for (const px of [s.x + 8, s.x + s.w - 11]) {
      R(x, px, s.y + 7, 3, bottom - s.y - 7, '#3C3026');
      R(x, px, s.y + 7, 1, bottom - s.y - 7, '#574534');
    }
  } else if (s.kind === 'plank') {
    R(x, s.x - 1, s.y, s.w + 2, 7, '#2B2119');
    R(x, s.x, s.y + 1, s.w, 5, '#A67C49');
    R(x, s.x, s.y + 1, s.w, 1, '#D1A76B');
    for (let px = s.x + 9; px < s.x + s.w - 2; px += 13) {
      R(x, px, s.y + 2, 1, 4, '#765731');
      R(x, px + 2, s.y + 3, 1, 1, '#4A3420');
    }
    R(x, s.x + 2, s.y + 8, 2, bottom - s.y - 8, '#514336');
    R(x, s.x + s.w - 4, s.y + 8, 2, bottom - s.y - 8, '#514336');
  } else if (s.kind === 'laundry') {
    R(x, s.x, s.y, s.w, 1, '#443B32');
    const cloth = ['#B5482E', '#E6DBC6', '#C48B2C', '#3F7362'];
    for (let px = s.x + 4, i = 0; px < s.x + s.w - 6; px += 12, i++) {
      R(x, px, s.y + 1, 9, 11 + (i % 2) * 3, cloth[i % cloth.length]);
      R(x, px + 1, s.y + 2, 1, 9, 'rgba(242,234,219,0.35)');
    }
  } else {
    drawAwning(x, s, bottom);
  }
}

/** Ближайшая твёрдая земля под платформой; над пропастью — до низа кадра. */
function supportBottom(level: LevelDef, s: OneWay): number {
  let bottom: number = VIEW.h;
  for (const solid of level.solids) {
    if (solid.kind !== 'ground') continue;
    if (solid.x < s.x + s.w && solid.x + solid.w > s.x) bottom = Math.min(bottom, solid.y);
  }
  return bottom;
}

function buildRooftopWorld(level: LevelDef): HTMLCanvasElement {
  const { c, x } = makeLayer(level.width, VIEW.h);
  const rnd = mulberry32(411);
  // Глубокий переулок внизу: из-за крыш видны только дальние коньки.
  R(x, 0, 184, level.width, VIEW.h - 184, '#1E2B39');
  for (let i = 0; i < 18; i++) {
    const bx = Math.floor(rnd() * level.width);
    const by = 190 + Math.floor(rnd() * 18);
    const bw = 22 + Math.floor(rnd() * 46);
    for (let row = 0; row < 4; row++) R(x, bx + row * 2, by - row * 2, bw - row * 4, 2, '#293A49');
  }
  // Бледная дымка между крышами, без градиента: две частые полосы.
  for (let px = 0; px < level.width; px += 4) {
    R(x, px, 181 + (px % 3), 2, 1, '#314657');
  }

  const roofs = level.solids.filter((s) => s.kind === 'ground').sort((a, b) => a.x - b.x);
  roofs.forEach((s, i) => {
    const tone = ROOF_TONES[i % ROOF_TONES.length];
    brickFill(x, s.x, s.y + 4, s.w, VIEW.h - s.y - 4, tone[0], tone[1], tone[2]);
    // Карниз и черепичный гребень.
    R(x, s.x - 3, s.y - 3, s.w + 6, 4, '#2A211C');
    R(x, s.x - 2, s.y - 2, s.w + 4, 3, '#8A4633');
    R(x, s.x - 2, s.y - 2, s.w + 4, 1, '#BE7653');
    for (let px = s.x + 2; px < s.x + s.w - 3; px += 9) R(x, px, s.y, 4, 1, '#633126');
    R(x, s.x, s.y + 4, s.w, 1, '#2B2A27');
    // Снег/утренний иней на отдельных скатах, чтобы крыши читались как крыши.
    for (let px = s.x + 5; px < s.x + s.w - 5; px += 17) R(x, px, s.y - 1, 5, 1, '#BD8B77');
    // Водосточная труба.
    R(x, s.x + 5, s.y + 5, 2, VIEW.h - s.y - 5, '#32404A');
    R(x, s.x + 5, s.y + 5, 1, VIEW.h - s.y - 5, '#516674');
    R(x, s.x + 4, s.y + 26, 4, 2, '#28343D');
    // Слуховые окна и тёплые огни.
    const wy = s.y + 20;
    windowBox(x, s.x + 21, wy, 11, 13, i % 2 === 0);
    if (s.w >= 88 && i !== 2) windowBox(x, s.x + s.w - 38, wy, 11, 13, i % 3 !== 1);
    if (s.w >= 115) windowBox(x, s.x + Math.round(s.w / 2) - 5, wy + 26, 11, 13, i % 2 === 1);
    R(x, s.x, s.y + 48, s.w, 2, '#2D3338');
    // Несколько кирпичей-бликов и плющ на нижнем ярусе.
    for (let k = 0; k < 14; k++) {
      const px = s.x + 6 + Math.floor(rnd() * Math.max(2, s.w - 12));
      const py = s.y + 54 + Math.floor(rnd() * 36);
      R(x, px, py, 1 + Math.floor(rnd() * 3), 1, rnd() < 0.5 ? '#4A6670' : '#344957');
    }
  });

  // Котельные трубы: низкие, не мешают бегу и дают дым для анимации.
  for (const [cx, cy] of ROOF_CHIMNEYS) {
    const roof = roofs.find((r) => cx >= r.x && cx < r.x + r.w);
    if (!roof) continue;
    R(x, cx - 3, cy, 7, roof.y - cy, '#4D3A30');
    R(x, cx - 3, cy, 2, roof.y - cy, '#77533D');
    R(x, cx - 5, cy - 2, 11, 3, '#2E2520');
    R(x, cx - 4, cy - 2, 8, 1, '#936348');
  }
  // Антенны стоят только на фактических коньках, а не в пролётах между ними.
  for (const i of [0, 2, 4, 6]) {
    const roof = roofs[i];
    if (!roof) continue;
    const ax = roof.x + Math.min(roof.w - 24, Math.max(12, Math.round(roof.w * 0.22)));
    const ay = roof.y;
    R(x, ax, ay - 21, 1, 21, '#2B343B');
    R(x, ax - 5, ay - 16, 11, 1, '#2B343B');
    R(x, ax - 3, ay - 20, 7, 1, '#2B343B');
    R(x, ax + 6, ay - 12, 1, 2, '#D4A557');
  }
  // Гирлянды натянуты между верхушками соседних котельных труб.
  for (const [left, right, sag] of [[0, 1, 9], [2, 3, 10], [4, 5, 11], [6, 7, 9]] as const) {
    const a = ROOF_CHIMNEYS[left];
    const b = ROOF_CHIMNEYS[right];
    if (a && b) bunting(x, a[0], a[1] - 2, b[0], b[1] - 2, sag);
  }

  for (const s of level.solids) if (s.kind === 'crate') drawCrateAt(x, s.x, s.y, s.w, s.h);
  for (const s of level.oneWays) drawLooseOneWay(x, s, supportBottom(level, s));
  drawPosters(x, level);
  return c;
}

// ---------------------------------------------------------------------------
// Третий район: праздничная площадь с лавками, флажками и черепичными домами.
// ---------------------------------------------------------------------------

const SQUARE_HOUSES: ReadonlyArray<readonly [string, string, string]> = [
  ['#79574B', '#62443B', '#946D5D'],
  ['#4B6760', '#3C534E', '#617E73'],
  ['#706250', '#5A4F40', '#897963'],
  ['#536375', '#41505F', '#6C7D8F'],
  ['#8A6040', '#6F4A31', '#A47B57'],
];

/** Дымоходы, которые buildSquareWorld реально нарисовал на последнем вызове. */
const SQUARE_CHIMNEYS: Array<readonly [number, number]> = [];

function buildSquareWorld(level: LevelDef): HTMLCanvasElement {
  const { c, x } = makeLayer(level.width, VIEW.h);
  const rnd = mulberry32(733);
  SQUARE_CHIMNEYS.length = 0;
  R(x, 0, 176, level.width, VIEW.h - 176, '#283A42');
  // Дальний ряд домов за площадью. Это фон за спинами героев, поэтому
  // он приглушён, но у домов есть скаты, трубы и окна: без плоских плит.
  let rowIndex = 0;
  for (let px = 0; px < level.width; ) {
    const bw = 48 + Math.floor(rnd() * 46);
    const top = 82 + Math.floor(rnd() * 30);
    const roofH = 9 + ((rowIndex * 3) % 5);
    const warm = rnd() < 0.45;
    R(x, px, top, bw, 176 - top, '#354750');
    R(x, px, top, 3, 176 - top, '#40535E');
    R(x, px + bw - 3, top, 3, 176 - top, '#2E3E48');
    R(x, px, top + 8, bw, 1, '#2D3C46');
    for (let ty = top + 15; ty < 174; ty += 9) {
      for (let tx = px + 3 + ((ty / 9 | 0) % 2) * 5; tx < px + bw - 5; tx += 13) {
        R(x, tx, ty, 5, 1, '#3E505A');
      }
    }
    const chx = px + 10 + ((rowIndex * 17) % Math.max(8, bw - 26));
    roofChimney(x, px, bw, top, roofH, chx, top - roofH - 5, 5, '#2B3741', '#40535D', '#25323B');
    for (let r = 0; r < roofH; r++) {
      const inset = Math.round((1 - (r + 1) / roofH) * ((bw + 6) / 2));
      const roofColor = r === 0 ? '#566B78' : r % 3 === 1 ? '#405260' : '#34444E';
      R(x, px - 3 + inset, top - roofH + r, bw + 6 - inset * 2, 1, roofColor);
    }
    R(x, px - 1, top - 1, bw + 2, 2, '#283640');
    for (let wy = top + 15; wy <= 158; wy += 20) {
      for (let wx = px + 9; wx < px + bw - 10; wx += 17) {
        const lit = warm ? (wx + wy + rowIndex) % 4 !== 0 : (wx + wy + rowIndex) % 7 === 0;
        R(x, wx - 1, wy - 1, 8, 10, '#28363F');
        R(x, wx, wy, 6, 8, lit ? '#C89A63' : '#4D6470');
        if (lit) R(x, wx, wy, 6, 2, '#E7C18A');
        else R(x, wx, wy + 6, 6, 2, '#3B505C');
        R(x, wx + 2, wy, 1, 8, '#28363F');
        R(x, wx, wy + 4, 6, 1, '#28363F');
      }
    }
    rowIndex++;
    px += bw + 5;
  }

  const grounds = level.solids.filter((s) => s.kind === 'ground').sort((a, b) => a.x - b.x);
  const housePalettes = [...SQUARE_HOUSES];
  grounds.forEach((s, gi) => {
    // Дома стоят только на своём твёрдом берегу.
    let hx = s.x + 4;
    let hi = gi * 2;
    while (hx < s.x + s.w - 40) {
      const remain = s.x + s.w - 4 - hx;
      const hw = Math.min(remain, remain < 100 ? remain : 58 + Math.floor(rnd() * 31));
      if (hw < 34) break;
      const top = 88 + Math.floor(rnd() * 30);
      const tone = housePalettes[hi % housePalettes.length];
      const mount = postersFor(level.id).find((p) => p.facadeId === `square-${hx}`);
      brickFill(x, hx, top, hw, 176 - top, tone[0], tone[1], tone[2]);
      R(x, hx - 1, top + 1, hw + 2, 2, '#2E2822');
      // Двускатная крыша: конёк сверху, карниз шире книзу (не наоборот).
      const roofH = 13 + Math.min(7, Math.floor(hw / 15));
      const peak = top - roofH;
      // Дымоход рисуем до ската: низ трубы продолжается до поверхности крыши
      // и частично скрыт ею, а не парит над коньком.
      const chx = hx + 10 + Math.floor(rnd() * Math.max(5, hw - 28));
      const chimneyTop = peak - 8;
      roofChimney(x, hx, hw, top, roofH, chx, chimneyTop, 8, '#4A382E', '#72523D', '#2B221C');
      SQUARE_CHIMNEYS.push([chx + 4, chimneyTop - 2]);
      for (let row = 0; row < roofH; row++) {
        const inset = Math.round((1 - (row + 1) / roofH) * ((hw + 6) / 2));
        const rx = hx - 3 + inset;
        const rw = hw + 6 - inset * 2;
        const roofColor = row === 0 ? '#8A5848' : row % 3 === 2 ? '#59392F' : '#3D2C2A';
        R(x, rx, peak + row, rw, 1, roofColor);
        if (row > 2 && row % 3 === 1) {
          for (let px = rx + 3 + (row % 2) * 4; px < rx + rw - 3; px += 11) R(x, px, peak + row, 5, 1, '#65473C');
        }
      }
      R(x, hx - 2, top - 2, hw + 4, 2, '#2D251F');
      R(x, hx - 1, top, hw + 2, 2, '#8D644C');
      // Окна: два этажа, где хватает ширины.
      const cols = Math.max(1, Math.floor((hw - 10) / 26));
      for (let cx = 0; cx < cols; cx++) {
        const wx = hx + Math.round(((cx + 0.5) * hw) / cols) - 5;
        const litTop = rnd() < 0.62;
        if (!mount) windowBox(x, wx, top + 19, 10, 13, litTop, cx % 2 === 0);
        if (top + 65 < 150) {
          const litBottom = rnd() < 0.45;
          if (!mount) windowBox(x, wx, top + 50, 10, 13, litBottom);
        }
      }
      // Дверь с козырьком.
      if (hw >= 54) {
        const dx = mount ? hx + 3 : hx + Math.floor(hw / 2) - 8;
        door(x, dx, 176, 16, hi % 2 === 0 ? '#2C4F45' : '#4C3B33', '#1E342D');
        if (mount) {
          R(x, dx - 2, 148, 16, 3, hi % 2 === 0 ? '#B5482E' : '#C48B2C');
          R(x, dx - 1, 151, 14, 1, '#2A211B');
        } else {
          R(x, dx - 3, 148, 22, 3, hi % 2 === 0 ? '#B5482E' : '#C48B2C');
          R(x, dx - 2, 151, 20, 1, '#2A211B');
        }
      } else if (hw >= 36) {
        windowBox(x, hx + Math.floor(hw / 2) - 5, 132, 10, 14, true);
      }
      // Вывеска-табличка у входа.
      if (hw >= 64 && !mount) {
        const sx = hx + 6;
        R(x, sx, top + 41, 22, 11, '#2D251F');
        R(x, sx + 1, top + 42, 20, 9, '#D7B16B');
        R(x, sx + 3, top + 45, 13, 1, '#4A3424');
        R(x, sx + 3, top + 47, 8, 1, '#4A3424');
      }
      hx += hw + 4;
      hi++;
    }

    // Брусчатка. Верхняя кромка чуть светлее — по ней читается край платформы.
    R(x, s.x, s.y, s.w, VIEW.h - s.y, '#3C3932');
    R(x, s.x, s.y, s.w, 2, '#9A876D');
    R(x, s.x, s.y + 2, s.w, 1, '#655A4A');
    R(x, s.x, s.y + 11, s.w, 1, '#302D27');
    R(x, s.x, s.y + 24, s.w, 1, '#302D27');
    for (let row = 0; row < 5; row++) {
      for (let px = s.x + (row % 2 ? 7 : 0); px < s.x + s.w - 2; px += 15) {
        R(x, px, s.y + 4 + row * 7, 1, 4, '#2F2C27');
        R(x, px + 2, s.y + 5 + row * 7, 5, 1, '#504A3F');
      }
    }
    // Пучки травы у бордюра.
    for (let k = 0; k < Math.floor(s.w / 18); k++) {
      const gx = s.x + 3 + Math.floor(rnd() * Math.max(1, s.w - 6));
      R(x, gx, s.y - 1, 1, 1 + Math.floor(rnd() * 2), rnd() < 0.5 ? '#6B8A61' : '#84976A');
    }
  });

  // Фонари и гирлянды делают площадь местом праздника, а не ещё одной улицей.
  // Стойки разведены с плакатами, флажками чекпоинтов и вывесками домов.
  for (const lx of SQUARE_LAMP_XS) lamp(x, lx, 176);
  // Гирлянды привязаны к дымоходам соседних домов, а не висят в пустоте.
  for (let i = 0; i + 1 < SQUARE_CHIMNEYS.length; i++) {
    const a = SQUARE_CHIMNEYS[i];
    const b = SQUARE_CHIMNEYS[i + 1];
    const dx = Math.abs(b[0] - a[0]);
    if (dx < 55 || dx > 190) continue;
    const left = a[0] < b[0] ? a : b;
    const right = a[0] < b[0] ? b : a;
    bunting(x, left[0], left[1], right[0], right[1], Math.min(14, Math.max(6, Math.round(dx * 0.07))));
  }
  // Зелёные флажки на древках, закреплённых на коньках и трубах.
  for (let i = 0; i < SQUARE_CHIMNEYS.length; i++) {
    const [fx, fy] = SQUARE_CHIMNEYS[i];
    const poleH = 8 + ((i * 3) % 7);
    const py = fy - poleH;
    R(x, fx, py, 1, poleH + 1, '#3A352E');
    R(x, fx + 1, py + 1, 8, 6, i % 2 ? '#2E5B4E' : '#3F7362');
    R(x, fx + 3, py + 3, 4, 2, '#E3B055');
    R(x, fx + 4, py + 2, 2, 1, '#E3B055');
  }
  for (const s of level.oneWays) {
    if (s.kind === 'awning') drawAwning(x, s, supportBottom(level, s), true);
    else drawLooseOneWay(x, s, supportBottom(level, s));
  }
  // Ящики нарисованы поверх навесов: тент уходит за передний ящик лавки,
  // а не пересекает его неправдоподобно. Коллизии при этом не меняются.
  for (const s of level.solids) if (s.kind === 'crate') drawCrateAt(x, s.x, s.y, s.w, s.h);
  drawPosters(x, level);
  return c;
}

function buildWorld(level: LevelDef): HTMLCanvasElement {
  if (level.theme === 'rooftops') return buildRooftopWorld(level);
  if (level.theme === 'square') return buildSquareWorld(level);
  return buildStreetWorld(level);
}

// ---------------------------------------------------------------------------
// Герой: пиксельный почтальон 12x22 в фуражке и с сумкой.
// ---------------------------------------------------------------------------

const SPRITE_COLORS: Record<string, string> = {
  k: '#1F2723',
  c: '#2E5B4E',
  C: '#3F7362',
  v: '#172621',
  o: '#C48B2C',
  O: '#E3B055',
  b: '#8A5B22',
  s: '#E3B78C',
  S: '#C08E63',
  d: '#3B3A32',
  B: '#2B241E',
};

const SPRITE_TOP: readonly string[] = [
  '....kkkk....',
  '...kcCCck...',
  '..kcCCccck..',
  '..kcccccckk.',
  '..kooooovvk.',
  '...ksssssk..',
  '...ksskssk..',
  '...ksSSSsk..',
  '..kkkkkkkk..',
  '.kOooCCccck.',
  '.kobkccccck.',
  '.kobkccocck.',
  '.kobkccccck.',
  '.kkkkccccck.',
  '....kooook..',
];

const SPRITE_LEGS: Record<string, readonly string[]> = {
  idle: ['....kcccck..', '....kddddk..', '....kddddk..', '....kddkdk..', '...kBBkkBBk.', '...kkkkkkkk.', '............'],
  runA: ['....kcccck..', '...kdddddk..', '...kddkkddk.', '..kddk.kddk.', '..kddk.kddk.', '..kBBk.kBBk.', '..kkkk.kkkk.'],
  runB: ['....kcccck..', '....kddddk..', '...kdddddk..', '...kdddddk..', '...kddkddk..', '...kBBkBBk..', '...kkkkkkk..'],
  runC: ['....kcccck..', '...kdddddk..', '..kddkkddk..', '.kddk..kddk.', '.kddk..kddk.', '.kBBk..kBBk.', '.kkkk..kkkk.'],
  jump: ['....kcccck..', '....kddddk..', '...kddddddk.', '..kddkkddk..', '..kddkkddk..', '..kBBkkBBk..', '..kkkkkkkk..'],
  fall: ['....kcccck..', '....kddddk..', '....kddddk..', '...kddkkddk.', '..kddk..kddk', '..kBBk..kBBk', '..kkkk..kkkk'],
};

type Pose = 'idle' | 'jump' | 'fall' | 'cheer';

const RUN_CYCLE = ['runA', 'runB', 'runC', 'runB'] as const;

function drawSprite(ctx: Ctx, rows: readonly string[], px: number, py: number, facing: number): void {
  ctx.save();
  if (facing < 0) {
    ctx.translate(px + 12, py);
    ctx.scale(-1, 1);
  } else {
    ctx.translate(px, py);
  }
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      if (ch === '.' || ch === ' ') continue;
      const color = SPRITE_COLORS[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(c, r, 1, 1);
    }
  }
  ctx.restore();
}

/** Маленький конверт-иконка (для письма и радости героя). */
function drawEnvelope(ctx: Ctx, ex: number, ey: number): void {
  R(ctx, ex, ey, 12, 9, PALETTE.ink);
  R(ctx, ex + 1, ey + 1, 10, 7, PALETTE.paper);
  R(ctx, ex + 1, ey + 7, 10, 1, '#D3C5AA');
  for (let k = 0; k < 4; k++) {
    R(ctx, ex + 1 + k, ey + 1 + k, 1, 1, '#B5873A');
    R(ctx, ex + 10 - k, ey + 1 + k, 1, 1, '#B5873A');
  }
  R(ctx, ex + 4, ey + 4, 4, 3, PALETTE.brick);
  R(ctx, ex + 5, ey + 4, 1, 1, PALETTE.brickLight);
  R(ctx, ex + 8, ey + 1, 2, 2, '#C48B2C');
}

/** Оригинальный зелёный ворчун: лохматый, с жёлтым шарфом и нахальной мордочкой. */
function drawVorchun(ctx: Ctx, e: EnemyView, time: number): void {
  const px = Math.round(e.x);
  const py = Math.round(e.y);
  const moving = !e.stunned;
  const bob = moving ? Math.round(Math.sin(time * 9 + e.id * 1.7)) : 0;
  const by = py + bob;
  const dark = '#1D3027';
  const deep = '#2E5940';
  const body = '#4D8A56';
  const light = '#79B56F';
  // Лапки.
  R(ctx, px + 2, py + 15, 4, 3, '#32271F');
  R(ctx, px + 10, py + 15, 4, 3, '#32271F');
  R(ctx, px + 2, py + 15, 4, 1, '#574533');
  R(ctx, px + 10, py + 15, 4, 1, '#574533');
  // Ушки-остроконечные пучки.
  R(ctx, px + 1, by + 2, 2, 5, deep);
  R(ctx, px + 13, by + 2, 2, 5, deep);
  R(ctx, px + 1, by + 2, 1, 2, light);
  R(ctx, px + 14, by + 2, 1, 2, '#A8C68E');
  // Бочкообразное тело по строкам.
  const widths = [6, 10, 12, 14, 16, 16, 16, 16, 16, 16, 14, 14, 12, 10, 8];
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i];
    const lx = px + Math.round((16 - w) / 2);
    const color = i < 3 ? deep : i < 7 ? body : i === 7 ? light : body;
    R(ctx, lx, by + i, w, 1, color);
    if (i >= 3 && i < 13 && w >= 12) {
      R(ctx, lx + 1, by + i, 1, 1, i < 6 ? light : '#5C9B60');
      R(ctx, lx + w - 2, by + i, 1, 1, deep);
    }
  }
  R(ctx, px, by + 1, 3, 3, body);
  R(ctx, px + 13, by + 1, 3, 3, body);
  // Ручки-царапки.
  R(ctx, px - 1, by + 8, 2, 5, deep);
  R(ctx, px - 2, by + 12, 2, 2, '#A8C68E');
  R(ctx, px + 15, by + 8, 2, 5, deep);
  R(ctx, px + 16, by + 12, 2, 2, '#A8C68E');
  // Глаза и хитрые брови.
  R(ctx, px + 3, by + 4, 3, 4, '#F4ECD8');
  R(ctx, px + 10, by + 4, 3, 4, '#F4ECD8');
  const look = e.dir > 0 ? 1 : 0;
  R(ctx, px + 4 + look, by + 5, 2, 2, dark);
  R(ctx, px + 11 + look, by + 5, 2, 2, dark);
  R(ctx, px + 3, by + 3, 4, 1, dark);
  R(ctx, px + 9, by + 3, 4, 1, dark);
  if (!moving) {
    // Ошарашенные звёздочки вместо зрачков.
    R(ctx, px + 4, by + 5, 2, 1, '#E3B055');
    R(ctx, px + 5, by + 4, 1, 3, '#E3B055');
    R(ctx, px + 11, by + 5, 2, 1, '#E3B055');
    R(ctx, px + 12, by + 4, 1, 3, '#E3B055');
  }
  // Нос и надутая нижняя губа.
  R(ctx, px + 7, by + 7, 2, 3, '#D8A279');
  R(ctx, px + 6, by + 9, 4, 1, '#C38A63');
  R(ctx, px + 8, by + 7, 1, 2, '#EDBD91');
  // Жёлтый шарф и светлое пузо.
  R(ctx, px + 2, by + 10, 12, 2, '#B6762E');
  R(ctx, px + 3, by + 10, 10, 1, '#E0AE52');
  R(ctx, px + 12, by + 11, 2, 4, '#B6762E');
  R(ctx, px + 5, by + 12, 6, 3, '#A8C68E');
  R(ctx, px + 6, by + 12, 4, 1, '#C3D99E');
  // Клочок-хохолок.
  R(ctx, px + 5, by - 1, 2, 2, deep);
  R(ctx, px + 9, by - 1, 2, 2, deep);
  R(ctx, px + 7, by - 2, 2, 2, light);
  if (e.carrying !== null) {
    // Украденное письмо подпрыгивает над головой, его видно издалека.
    const oy = e.stunned ? 0 : Math.round(Math.sin(time * 8 + e.id) * 2);
    R(ctx, px - 6, by - 19 + oy, 16, 13, '#3B2A1E');
    drawEnvelope(ctx, px - 5, by - 18 + oy);
    R(ctx, px - 4, by - 22 + oy, 1, 4, PALETTE.ochrePale);
    R(ctx, px + 2, by - 23 + oy, 1, 5, PALETTE.ochrePale);
    R(ctx, px - 7, by - 16 + oy, 1, 1, PALETTE.ochrePale);
  }
  if (e.stunned) {
    const s = Math.sin(time * 10 + e.id) > 0 ? 1 : 0;
    R(ctx, px + 1 + s, by - 9, 2, 2, '#F0D07A');
    R(ctx, px + 13 - s, by - 11, 1, 1, '#F0D07A');
    R(ctx, px + 8, by - 13, 1, 1, '#F0D07A');
  }
}

function pixelLine(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, width: number, color: string): void {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    R(ctx, Math.round(x0 + (x1 - x0) * t - width / 2), Math.round(y0 + (y1 - y0) * t - width / 2), width, width, color);
  }
}

/** Раскрытая ладонь жеста 67: четыре пальца вверх и оттопыренный большой. */
function drawOpenPalm(ctx: Ctx, hx: number, hy: number, side: 1 | -1): void {
  const ink = '#3D3026';
  const skin = '#E8BA8D';
  const light = '#F8D5AE';
  const shade = '#C18E65';
  R(ctx, hx - 1, hy - 3, 9, 11, ink);
  R(ctx, hx, hy - 2, 7, 9, skin);
  R(ctx, hx + 1, hy - 1, 5, 6, light);
  for (const fx of [1, 3, 5]) R(ctx, hx + fx, hy - 4, 1, 4, skin);
  R(ctx, hx, hy - 3, 1, 4, skin);
  R(ctx, hx + 2, hy - 5, 1, 4, skin);
  R(ctx, hx + 4, hy - 4, 1, 4, skin);
  R(ctx, hx + 6, hy - 2, 1, 3, skin);
  R(ctx, hx + 2, hy - 5, 1, 1, light);
  R(ctx, hx + 4, hy - 4, 1, 1, light);
  const tx = side < 0 ? hx - 2 : hx + 7;
  R(ctx, tx, hy + 1, 2, 4, skin);
  R(ctx, tx, hy + 1, 2, 1, light);
  R(ctx, hx + 1, hy + 4, 5, 1, shade);
  R(ctx, hx + 2, hy + 6, 3, 1, shade);
  R(ctx, hx + 1, hy + 1, 1, 3, light);
}

// ---------------------------------------------------------------------------
// Частицы
// ---------------------------------------------------------------------------

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  gravity: number;
  kind: 'dust' | 'spark' | 'drop';
  alpha: number;
}

interface Smoke {
  x: number;
  y: number;
  vy: number;
  vx: number;
  life: number;
  max: number;
  size: number;
}

interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
}

const CHIMNEYS: ReadonlyArray<readonly [number, number]> = [
  [70, 83],
  [188, 66],
  [366, 83],
  [474, 78],
  [570, 92],
  [672, 83],
  [862, 62],
  [934, 89],
  [1025, 56],
];

export interface RendererOptions {
  reducedMotion?: boolean;
}

/**
 * Рендерер. Один экземпляр на страницу. Не знает про DOM-интерфейс,
 * только рисует сцену в переданный контекст внутреннего разрешения 384x216.
 */
export class Renderer {
  reducedMotion: boolean;
  private level: LevelDef = LEVEL;
  private chimneys: ReadonlyArray<readonly [number, number]> = CHIMNEYS;
  private sky: HTMLCanvasElement;
  private far: HTMLCanvasElement;
  private mid: HTMLCanvasElement;
  private world: HTMLCanvasElement;
  private camX = 0;
  private time = 0;
  private shake = 0;
  private shakeX = 0;
  private rnd = mulberry32(2025);
  private particles: Particle[] = [];
  private smoke: Smoke[] = [];
  private smokeClock = 0;
  private motes: Mote[] = [];
  private motesClock = 0;

  constructor(options: RendererOptions = {}) {
    this.reducedMotion = options.reducedMotion ?? false;
    this.sky = buildSky(LEVEL.theme);
    this.far = buildFar(LEVEL.theme);
    this.mid = buildMid(LEVEL.theme, midLayerWidth(LEVEL));
    this.world = buildWorld(LEVEL);
    this.resetCamera();
  }

  /** Перестроить запечённые слои при переходе на другой район кампании. */
  setLevel(level: LevelDef): void {
    if (this.level === level) return;
    this.level = level;
    this.sky = buildSky(level.theme);
    this.far = buildFar(level.theme);
    this.mid = buildMid(level.theme, midLayerWidth(level));
    this.world = buildWorld(level);
    this.chimneys =
      level.theme === 'rooftops' ? ROOF_CHIMNEYS : level.theme === 'square' ? SQUARE_CHIMNEYS : CHIMNEYS;
    this.resetCamera();
  }

  /** Перерисовать запечённый мир после подгрузки декоративных плакатов. */
  refreshArt(): void {
    this.world = buildWorld(this.level);
  }

  /** Смена системной настройки на лету: дым, пыльца и тряска замирают сразу. */
  setReducedMotion(value: boolean): void {
    this.reducedMotion = value;
    if (!value) return;
    this.smoke = [];
    this.motes = [];
    this.particles = [];
    this.shake = 0;
  }

  /** Камера в начало координат (старт, рестарт, возврат в меню). */
  resetCamera(): void {
    this.camX = 0;
    this.particles = [];
    this.smoke = [];
    this.motes = [];
    this.shake = 0;
    this.time = 0;
  }

  /** События логики превращаются в частицы, тряску и конфетти. */
  onEvent(e: GameEvent, game: PismoGame): void {
    const p = game.player;
    const cx = p.x + p.w / 2;
    switch (e.type) {
      case 'jump': {
        if (this.reducedMotion) break;
        for (let i = 0; i < 4; i++) {
          this.add(cx - 5 + this.rnd() * 10, p.y + p.h - 1, (this.rnd() - 0.5) * 36, -6 - this.rnd() * 14, 0.3 + this.rnd() * 0.2, 1 + Math.round(this.rnd()), '#CDB998', 0, 'dust');
        }
        break;
      }
      case 'land': {
        if (this.reducedMotion) break;
        for (let i = 0; i < 5; i++) {
          this.add(cx - 6 + this.rnd() * 12, p.y + p.h - 1, (this.rnd() - 0.5) * 56, -4 - this.rnd() * 14, 0.25 + this.rnd() * 0.2, 1 + Math.round(this.rnd()), '#C6B08C', 12, 'dust');
        }
        break;
      }
      case 'letter': {
        const l = game.level.letters[e.index];
        const n = this.reducedMotion ? 5 : 16;
        const cols = [PALETTE.paper, PALETTE.ochreLight, PALETTE.ochrePale, PALETTE.ochre, '#FFFFFF'];
        for (let i = 0; i < n; i++) {
          const ang = (i / n) * Math.PI * 2 + this.rnd() * 0.5;
          const sp = 26 + this.rnd() * 50;
          this.add(l.x, l.y, Math.cos(ang) * sp, Math.sin(ang) * sp - 18, 0.4 + this.rnd() * 0.45, 1 + Math.round(this.rnd()), cols[i % cols.length], 110, 'spark');
        }
        break;
      }
      case 'checkpoint': {
        const cp = game.level.checkpoints[Math.max(0, e.index - 1)];
        const n = this.reducedMotion ? 3 : 9;
        for (let i = 0; i < n; i++) {
          this.add(cp.x + (this.rnd() - 0.5) * 8, cp.y - 26 + this.rnd() * 6, (this.rnd() - 0.5) * 40, -18 - this.rnd() * 30, 0.4 + this.rnd() * 0.3, 1 + Math.round(this.rnd()), i % 2 ? PALETTE.ochre : PALETTE.ochreLight, 90, 'spark');
        }
        break;
      }
      case 'splash': {
        this.shake = this.reducedMotion ? 0 : 0.2;
        this.shakeX = this.rnd() < 0.5 ? -2 : 2;
        const n = this.reducedMotion ? 7 : 20;
        const cols = [PALETTE.waterLight, PALETTE.waterFoam, PALETTE.waterLight, '#5A8796'];
        for (let i = 0; i < n; i++) {
          const ang = -Math.PI / 2 + (this.rnd() - 0.5) * 2.2;
          const sp = 40 + this.rnd() * 95;
          this.add(e.x + (this.rnd() - 0.5) * 18, e.y, Math.cos(ang) * sp, Math.sin(ang) * sp, 0.5 + this.rnd() * 0.45, 1 + Math.round(this.rnd()), cols[i % cols.length], 330, 'drop');
        }
        break;
      }
      case 'locked': {
        const n = this.reducedMotion ? 2 : 5;
        for (let i = 0; i < n; i++) {
          this.add(game.level.mailbox.x + (this.rnd() - 0.5) * 10, game.level.mailbox.baseY - 28, (this.rnd() - 0.5) * 30, -14 - this.rnd() * 18, 0.35 + this.rnd() * 0.2, 1, '#D9C6A6', 40, 'dust');
        }
        break;
      }
      case 'theft': {
        this.shake = this.reducedMotion ? 0 : 0.18;
        this.shakeX = e.x < cx ? 2 : -2;
        const n = this.reducedMotion ? 4 : 14;
        const cols = ['#4E8C63', '#8FBF7E', '#E9D6A5', '#2E5B4E'];
        for (let i = 0; i < n; i++) {
          this.add(e.x + (this.rnd() - 0.5) * 12, e.y + (this.rnd() - 0.5) * 10, (this.rnd() - 0.5) * 75, -22 - this.rnd() * 46, 0.35 + this.rnd() * 0.3, 1 + Math.round(this.rnd()), cols[i % cols.length], 140, 'spark');
        }
        break;
      }
      case 'recover': {
        const n = this.reducedMotion ? 5 : 20;
        const cols = [PALETTE.ochrePale, '#FFFFFF', '#8FBF7E', PALETTE.ochreLight];
        for (let i = 0; i < n; i++) {
          const ang = (i / n) * Math.PI * 2;
          const sp = 24 + this.rnd() * 52;
          this.add(e.x, e.y, Math.cos(ang) * sp, Math.sin(ang) * sp - 22, 0.35 + this.rnd() * 0.35, 1 + Math.round(this.rnd()), cols[i % cols.length], 90, 'spark');
        }
        break;
      }
      case 'bump': {
        if (!this.reducedMotion) {
          for (let i = 0; i < 5; i++) {
            this.add(e.x + (this.rnd() - 0.5) * 10, e.y, (this.rnd() - 0.5) * 45, -10 - this.rnd() * 20, 0.25 + this.rnd() * 0.2, 1, '#A8B79C', 70, 'dust');
          }
        }
        break;
      }
      case 'win': {
        const n = this.reducedMotion ? 12 : 60;
        const cols = [PALETTE.ochre, PALETTE.ochreLight, PALETTE.paper, PALETTE.brick, PALETTE.pine, PALETTE.dustBlue, '#E6DBC6'];
        for (let i = 0; i < n; i++) {
          this.add(this.camX + 10 + this.rnd() * (VIEW.w - 20), 10 + this.rnd() * 70, (this.rnd() - 0.5) * 50, -30 + this.rnd() * 70, 1.2 + this.rnd() * 1.4, 1 + Math.round(this.rnd() * 2), cols[i % cols.length], 80, 'spark');
        }
        break;
      }
      default:
        break;
    }
  }

  private add(
    x: number,
    y: number,
    vx: number,
    vy: number,
    life: number,
    size: number,
    color: string,
    gravity: number,
    kind: Particle['kind'],
  ): void {
    if (this.particles.length >= 320) this.particles.shift();
    this.particles.push({ x, y, vx, vy, life, max: life, size, color, gravity, kind, alpha: 1 });
  }

  /** Двигать камеру и анимации. Вызывается, только когда игра идёт (не на паузе). */
  render(ctx: Ctx, game: PismoGame, dt: number, active: boolean): void {
    if (game.level !== this.level) this.setLevel(game.level);
    if (active) this.time += dt;

    const p = game.player;
    const target = clamp(p.x + p.w / 2 - VIEW.w / 2 + p.facing * 14, 0, Math.max(0, game.level.width - VIEW.w));
    if (Math.abs(target - this.camX) > 230) this.camX = target;
    else if (active && dt > 0) this.camX += (target - this.camX) * (1 - Math.exp(-dt * 7));
    if (this.camX < 0) this.camX = 0;

    if (active && dt > 0) {
      this.updateAmbient(dt, game);
      if (this.shake > 0) this.shake = Math.max(0, this.shake - dt);
    }

    const cam = Math.round(this.camX);
    let shx = 0;
    let shy = 0;
    if (this.shake > 0 && !this.reducedMotion) {
      const k = this.shake / 0.2;
      shx = Math.round(this.shakeX * k);
      shy = k > 0.5 ? -1 : 0;
    }

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.sky, 0, 0);
    ctx.drawImage(this.far, -Math.round(this.camX * 0.16), 0);
    ctx.drawImage(this.mid, -Math.round(this.camX * 0.42), 0);
    ctx.drawImage(this.world, -cam, 0);

    ctx.save();
    ctx.translate(-cam + shx, shy);
    this.drawWater(ctx, game);
    this.drawCheckpoints(ctx, game);
    this.drawMailbox(ctx, game);
    this.drawLetters(ctx, game);
    this.drawSmoke(ctx, cam);
    this.drawMotes(ctx, cam);
    this.drawEnemies(ctx, game);
    this.drawPlayer(ctx, game);
    this.drawParticles(ctx, cam);
    if (game.phase === 'won') this.drawCelebration(ctx, game);
    ctx.restore();
  }

  private updateAmbient(dt: number, _game: PismoGame): void {
    for (const p of this.particles) {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += p.gravity * dt;
      if (p.kind === 'dust') p.vx *= 1 - Math.min(1, dt * 3);
    }
    this.particles = this.particles.filter((p) => p.life > 0);

    if (!this.reducedMotion) {
      this.smokeClock -= dt;
      if (this.smokeClock <= 0) {
        this.smokeClock = 0.45;
        const left = this.camX - 12;
        const right = this.camX + VIEW.w + 12;
        for (const [sx, sy] of this.chimneys) {
          if (sx < left || sx > right) continue;
          if (this.smoke.length > 60) continue;
          this.smoke.push({
            x: sx + 3 + this.rnd() * 2,
            y: sy - 2,
            vx: 5 + this.rnd() * 5,
            vy: -6 - this.rnd() * 4,
            life: 2.2 + this.rnd() * 0.8,
            max: 3,
            size: 1 + Math.round(this.rnd() * 2),
          });
        }
      }
      this.motesClock -= dt;
      if (this.motesClock <= 0 && this.motes.length < 14) {
        this.motesClock = 0.28;
        const life = 3 + this.rnd() * 2.5;
        this.motes.push({
          x: this.camX + this.rnd() * VIEW.w,
          y: 96 + this.rnd() * 80,
          vx: -4 - this.rnd() * 9,
          vy: -2 + this.rnd() * 5,
          life,
          max: life,
        });
      }
    }

    if (!this.reducedMotion) {
      for (const s of this.smoke) {
        s.life -= dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.vx += 3 * dt;
        s.vy -= 1.5 * dt;
      }
      this.smoke = this.smoke.filter((s) => s.life > 0);
    }
    if (!this.reducedMotion) {
      for (const m of this.motes) {
        m.life -= dt;
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        m.vy += Math.sin((this.time + m.x * 0.05) * 2) * 3 * dt;
      }
      this.motes = this.motes.filter((m) => m.life > 0);
    }
  }

  private drawWater(ctx: Ctx, game: PismoGame): void {
    const t = this.time;
    for (const w of game.level.water) {
      const top = w.y;
      R(ctx, w.x, top, w.w, VIEW.h - top, PALETTE.waterDeep);
      R(ctx, w.x, top, w.w, 2, '#5A8494');
      R(ctx, w.x, top + 2, w.w, 9, '#385F72');
      // Волны: две бегущие синусоиды, без сглаживания.
      for (let xx = w.x; xx < w.x + w.w; xx += 2) {
        const wave = Math.sin(xx * 0.42 + t * 3.1 + w.x * 0.13);
        const yy = top + (wave > 0.45 ? 0 : 1);
        R(ctx, xx, yy, 2, 1, wave > 0.45 ? PALETTE.waterFoam : PALETTE.waterLight);
        if (wave > 0.55) R(ctx, xx + 1, yy + 1, 1, 1, PALETTE.waterLight);
      }
      // Блики в толще воды, медленно плывут.
      for (let i = 0; i < Math.floor(w.w / 7); i++) {
        const span = w.w - 6;
        const drift = Math.round(t * 7 * (i % 2 ? 1 : -1));
        const bx = w.x + 2 + ((((i * 23 + drift) % span) + span) % span);
        const by = top + 7 + ((i * 11) % 12);
        if (by < VIEW.h - 2) R(ctx, bx, by, 3 + (i % 3), 1, i % 3 === 0 ? '#4F7C8D' : '#355B6E');
      }
      // Пена у кромки.
      for (let k = 0; k < 4; k++) {
        const off = (Math.floor(t * 8) + k) % 4;
        R(ctx, w.x + 1 + off, top + 4 + k * 3, 1 + (k % 2), 1, '#A9C4C4');
        R(ctx, w.x + w.w - 3 - off, top + 5 + k * 3, 1 + ((k + 1) % 2), 1, '#A9C4C4');
      }
    }
  }

  private drawCheckpoints(ctx: Ctx, game: PismoGame): void {
    for (let i = 0; i < game.level.checkpoints.length; i++) {
      const cp = game.level.checkpoints[i];
      const on = game.checkpoint >= cp.id;
      const top = cp.y - 27;
      // Столб с основанием.
      R(ctx, cp.x - 2, cp.y - 1, 5, 2, '#2A211B');
      R(ctx, cp.x - 1, top, 2, 26, '#2B2620');
      R(ctx, cp.x - 1, top, 1, 26, on ? '#E3B055' : '#77838C');
      R(ctx, cp.x - 2, top - 2, 4, 3, on ? '#F0C36B' : '#8A949A');
      R(ctx, cp.x - 1, top - 3, 2, 1, on ? '#F0C36B' : '#8A949A');
      if (on) {
        const flutter = Math.sin(this.time * 6 + i * 1.7) > 0.1 ? 2 : 0;
        // Флажок-вымпел: ступенчатые строки вместо ровного прямоугольника.
        const fw = 11 + flutter;
        R(ctx, cp.x + 1, top + 1, fw - 3, 1, '#E3B055');
        R(ctx, cp.x + 1, top + 2, fw, 3, '#C48B2C');
        R(ctx, cp.x + 1, top + 2, fw, 1, '#E3B055');
        R(ctx, cp.x + 1, top + 5, fw - 2, 1, '#C48B2C');
        R(ctx, cp.x + 1, top + 6, fw - 5, 1, '#A87425');
        R(ctx, cp.x + 5, top + 3, 3, 2, '#F2EADB');
        R(ctx, cp.x + 6, top + 3, 1, 1, '#B5482E');
      } else {
        // Опущенный серый флажок.
        R(ctx, cp.x + 1, top + 3, 3, 8, '#5B6D7E');
        R(ctx, cp.x + 3, top + 6, 2, 5, '#6E7F8F');
        R(ctx, cp.x + 2, top + 3, 1, 8, '#7C8B98');
        R(ctx, cp.x + 2, top + 11, 3, 1, '#4A5B6B');
      }
    }
  }

  private drawMailbox(ctx: Ctx, game: PismoGame): void {
    const cx = game.level.mailbox.x;
    const base = game.level.mailbox.baseY;
    const ready = game.letters === game.level.letters.length && game.phase !== 'won';
    const ink = PALETTE.ink;
    const brick = PALETTE.brick;

    // Основание.
    R(ctx, cx - 11, base - 3, 22, 3, '#231D18');
    R(ctx, cx - 10, base - 3, 20, 2, '#3A2C24');
    R(ctx, cx - 7, base - 2, 14, 1, '#5E3B2C');
    // Контур и корпус с куполом.
    R(ctx, cx - 8, base - 24, 16, 22, ink);
    R(ctx, cx - 6, base - 26, 12, 2, ink);
    R(ctx, cx - 4, base - 28, 8, 2, ink);
    R(ctx, cx - 4, base - 27, 8, 1, brick);
    R(ctx, cx - 6, base - 25, 12, 2, brick);
    R(ctx, cx - 7, base - 23, 14, 20, brick);
    R(ctx, cx - 7, base - 23, 2, 20, PALETTE.brickLight);
    R(ctx, cx - 5, base - 25, 3, 1, '#E08A6A');
    R(ctx, cx - 3, base - 27, 4, 1, '#E08A6A');
    R(ctx, cx + 5, base - 23, 2, 20, PALETTE.brickDark);
    R(ctx, cx - 7, base - 5, 14, 2, PALETTE.brickDark);
    // Щель для писем: пустая тёмная или со светлым конвертом.
    R(ctx, cx - 5, base - 19, 10, 3, '#241C18');
    R(ctx, cx - 4, base - 19, 8, 1, ready ? PALETTE.ochrePale : '#6B3A2A');
    if (game.letters > 0) R(ctx, cx - 3, base - 18, 7 - Math.max(0, 3 - game.letters), 1, PALETTE.paper);
    // Табличка с индексом.
    R(ctx, cx - 6, base - 12, 12, 5, '#231D18');
    R(ctx, cx - 5, base - 12, 10, 4, PALETTE.paperDark);
    R(ctx, cx - 5, base - 12, 10, 1, PALETTE.paper);
    for (let i = 0; i < 3; i++) R(ctx, cx - 3 + i * 3, base - 11, 2, 2, '#3A3A32');
    // Флажок: поднят, когда все письма собраны.
    R(ctx, cx + 8, base - 25, 1, 12, ink);
    if (ready) {
      R(ctx, cx + 9, base - 25, 7, 5, PALETTE.ochre);
      R(ctx, cx + 9, base - 25, 7, 1, PALETTE.ochreLight);
      R(ctx, cx + 9, base - 21, 5, 1, '#A87425');
    } else {
      R(ctx, cx + 9, base - 17, 5, 4, '#596B7C');
      R(ctx, cx + 9, base - 17, 5, 1, '#7A8B99');
    }
    if (ready) {
      // Конверт парит над ящиком: понятный знак «готово».
      const bob = Math.round(Math.sin(this.time * 3.4) * 1.5);
      const ey = base - 50 + bob;
      drawEnvelope(ctx, cx - 6, ey);
      const tw = Math.floor(this.time * 5) % 3;
      const spark = tw === 0 ? [[-11, 1], [11, -2], [-8, 8]] : tw === 1 ? [[-12, -3], [10, 6], [2, -8]] : [[-10, 5], [11, 2], [-3, -7]];
      for (const [dx, dy] of spark) {
        const sx = cx + dx;
        const sy = ey + 4 + dy;
        R(ctx, sx - 1, sy, 3, 1, PALETTE.ochrePale);
        R(ctx, sx, sy - 1, 1, 3, PALETTE.ochrePale);
      }
    }
  }

  private drawLetters(ctx: Ctx, game: PismoGame): void {
    for (let i = 0; i < game.level.letters.length; i++) {
      if (game.collected[i]) continue;
      const l = game.level.letters[i];
      const bob = Math.round(Math.sin(this.time * 2.6 + i * 1.9) * 1.6);
      const ex = l.x - 6;
      const ey = l.y - 4 + bob;
      // Мягкое пятно света: редкие тёплые пиксели крестом.
      R(ctx, ex - 5, ey + 4, 22, 1, '#C09A62');
      R(ctx, ex + 2, ey - 3, 8, 1, '#C09A62');
      R(ctx, ex + 4, ey - 4, 4, 1, '#D9B575');
      drawEnvelope(ctx, ex, ey);
      // Искра: одна из четырёх позиций по кругу.
      const phase = Math.floor(this.time * 3 + i * 1.3) % 4;
      const pos: ReadonlyArray<readonly [number, number]> = [
        [-4, -5],
        [13, -3],
        [14, 10],
        [-5, 10],
      ];
      const [ox, oy] = pos[(phase + 4) % 4];
      const sx = ex + ox;
      const sy = ey + oy;
      const color = '#F8E7B4';
      R(ctx, sx - 1, sy, 3, 1, color);
      R(ctx, sx, sy - 1, 1, 3, color);
      R(ctx, sx - 2, sy, 1, 1, PALETTE.ochreLight);
      R(ctx, sx + 2, sy, 1, 1, PALETTE.ochreLight);
    }
  }

  private drawSmoke(ctx: Ctx, cam: number): void {
    for (const s of this.smoke) {
      if (s.x < cam - 12 || s.x > cam + VIEW.w + 12) continue;
      const k = s.life / s.max;
      ctx.globalAlpha = Math.min(0.5, k * 0.5);
      R(ctx, s.x, s.y, s.size + (k < 0.5 ? 1 : 0), s.size, '#93A3AB');
    }
    ctx.globalAlpha = 1;
  }

  private drawMotes(ctx: Ctx, cam: number): void {
    for (const m of this.motes) {
      if (m.x < cam - 4 || m.x > cam + VIEW.w + 4) continue;
      const t = m.life / m.max;
      ctx.globalAlpha = Math.sin(Math.min(1, t) * Math.PI) * 0.55;
      R(ctx, m.x, m.y, 1, 1, '#F0E0BE');
    }
    ctx.globalAlpha = 1;
  }

  private drawEnemies(ctx: Ctx, game: PismoGame): void {
    for (const e of game.enemies) drawVorchun(ctx, e, this.time);
  }

  /**
   * Победный жест 67: две раскрытые ладони поочерёдно взвешивают невидимое
   * «шесть-семь», над героем вспыхивает крупное 67. Рисуется поверх мира,
   * пока итоговая карточка ещё не открыта.
   */
  private drawCelebration(ctx: Ctx, game: PismoGame): void {
    const p = game.player;
    const cx = Math.round(p.x + p.w / 2);
    const cy = Math.round(p.y + p.h / 2);
    const t = this.time;

    // Пунктирные лучи-звёздочка вокруг героя.
    ctx.save();
    ctx.globalAlpha = this.reducedMotion ? 0.32 : 0.55;
    for (let i = 0; i < 18; i++) {
      const angle = (i / 18) * Math.PI * 2 + (this.reducedMotion ? 0 : t * 0.22);
      for (let dist = 25; dist < 46; dist += 6) {
        R(ctx, cx + Math.cos(angle) * dist - 1, cy + Math.sin(angle) * dist - 1, 2, 2, i % 3 === 0 ? '#FFF0B3' : '#D99A3C');
      }
    }
    ctx.restore();

    // Руки двигаются в противофазе, как две чаши весов.
    const swing = this.reducedMotion ? 0.68 : 0.5 + 0.5 * Math.sin(t * 7.5);
    const leftY = p.y + 11 - Math.round(swing * 18);
    const rightY = p.y + 11 - Math.round((1 - swing) * 18);
    const shoulderY = p.y + 11;
    pixelLine(ctx, cx - 4, shoulderY, cx - 17, leftY, 3, PALETTE.pine);
    pixelLine(ctx, cx + 4, shoulderY, cx + 17, rightY, 3, PALETTE.pine);
    pixelLine(ctx, cx - 6, shoulderY + 1, cx - 16, leftY, 1, PALETTE.pineLight);
    pixelLine(ctx, cx + 6, shoulderY + 1, cx + 16, rightY, 1, PALETTE.pineLight);
    // Золотые манжеты.
    R(ctx, cx - 21, leftY - 1, 4, 5, '#E3B055');
    R(ctx, cx + 13, rightY - 1, 4, 5, '#E3B055');
    drawOpenPalm(ctx, cx - 22, leftY - 4, -1);
    drawOpenPalm(ctx, cx + 13, rightY - 4, 1);

    const ty = p.y - 55;
    const tx = cx - 17;
    pixelText(ctx, '67', tx + 2, ty + 2, 5, '#1F2723');
    pixelText(ctx, '67', tx, ty, 5, '#FFE69A');
    R(ctx, cx - 22, ty + 28, 44, 2, '#C48B2C');
    R(ctx, cx - 18, ty + 30, 36, 1, '#F3D592');
    // Редкие искры по краям надписи.
    const spark = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(t * 8);
    const sparks: ReadonlyArray<readonly [number, number, number]> = [
      [-28, 7, 2 + Math.round(spark * 2)],
      [29, 13, 2 + Math.round((1 - spark) * 2)],
      [-25, 23, 1 + Math.round((1 - spark) * 2)],
      [25, 1, 1 + Math.round(spark * 2)],
    ];
    for (const [dx, dy, len] of sparks) {
      R(ctx, cx + dx - 1, ty + dy, 3, 1, '#FFF0B3');
      R(ctx, cx + dx, ty + dy + 1 - len, 1, len * 2 + 1, '#FFF0B3');
    }
  }

  private drawPlayer(ctx: Ctx, game: PismoGame): void {
    const p = game.player;
    const px = Math.round(p.x);
    const py = Math.round(p.y);
    if (game.phase === 'won') {
      // В победной сцене герой стоит ровно; руки 67 рисует drawCelebration.
      R(ctx, px + 1, py + p.h - 1, 10, 1, 'rgba(31,39,35,0.35)');
      drawSprite(ctx, [...SPRITE_TOP, ...SPRITE_LEGS.idle], px, py, 1);
      return;
    }
    let pose: Pose;
    let rows: readonly string[];
    let bob = 0;
    if (game.cheerTimer > 0) {
      pose = 'cheer';
      rows = [...SPRITE_TOP, ...SPRITE_LEGS.jump];
    } else if (!p.onGround) {
      pose = p.vy < -10 ? 'jump' : 'fall';
      rows = [...SPRITE_TOP, ...SPRITE_LEGS[pose]];
    } else if (Math.abs(p.vx) > 14) {
      pose = 'idle';
      const frame = Math.floor(this.time * 11) % RUN_CYCLE.length;
      rows = [...SPRITE_TOP, ...SPRITE_LEGS[RUN_CYCLE[frame]]];
      bob = frame % 2 === 1 ? -1 : 0;
    } else {
      pose = 'idle';
      rows = [...SPRITE_TOP, ...SPRITE_LEGS.idle];
    }
    // Короткая тень под ногами на земле: просто более тёмная полоска.
    if (p.onGround) R(ctx, px + 1, py + p.h - 1, 10, 1, 'rgba(31,39,35,0.35)');
    drawSprite(ctx, rows, px, py + bob, p.facing);
    if (pose === 'cheer') {
      const k = 1 - game.cheerTimer / 0.34;
      const ex = px;
      const ey = py - 9 - Math.round(k * 8);
      ctx.globalAlpha = k < 0.7 ? 1 : Math.max(0, 1 - (k - 0.7) / 0.3);
      drawEnvelope(ctx, ex, ey);
      ctx.globalAlpha = 1;
      for (const [dx, dy] of [[-4, 0], [16, 3], [6, -5]] as const) {
        R(ctx, ex + dx - 1, ey + dy, 3, 1, PALETTE.ochrePale);
        R(ctx, ex + dx, ey + dy - 1, 1, 3, PALETTE.ochrePale);
      }
    }
  }

  private drawParticles(ctx: Ctx, cam: number): void {
    for (const p of this.particles) {
      if (p.x < cam - 10 || p.x > cam + VIEW.w + 10) continue;
      const t = p.life / p.max;
      const fade = p.kind === 'spark' ? Math.min(1, t / 0.35) : Math.min(1, t / 0.5);
      ctx.globalAlpha = Math.max(0, Math.min(1, fade));
      R(ctx, p.x, p.y, p.size, p.size, p.color);
    }
    ctx.globalAlpha = 1;
  }
}
