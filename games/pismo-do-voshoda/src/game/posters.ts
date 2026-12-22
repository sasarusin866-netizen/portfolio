/**
 * Decorative facade posters.  These are fixed world-space objects, not
 * collectibles: every level gets both motifs, on two different buildings.
 * The renderer reads this table; tests check the placement contract.
 */
export type PosterId = 'postmaster' | 'lamplighter';

export interface PosterMount {
  posterId: PosterId;
  /** Stable identifier of the generated facade that carries the poster. */
  facadeId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const POSTER_WIDTH = 44;
export const POSTER_HEIGHT = 52;
export const POSTER_ASPECT = POSTER_WIDTH / POSTER_HEIGHT;
export const POSTER_IDS: readonly PosterId[] = ['postmaster', 'lamplighter'];
export const POSTER_FILES: Readonly<Record<PosterId, string>> = {
  postmaster: 'assets/posters/postmaster.png',
  lamplighter: 'assets/posters/lamplighter.png',
};
export const POSTER_TITLES: Readonly<Record<PosterId, string>> = {
  postmaster: 'До восхода',
  lamplighter: 'Город ждёт',
};

/** Столбы фонарей площади: разведены с плакатами и вывесками, а не спрятаны за ними. */
export const SQUARE_LAMP_XS: readonly number[] = [62, 648, 1196];

/**
 * World coordinates in logical 384x216 pixels.  Sloboda's manual windows on
 * the marked facades are omitted; Kryshi's second window on roof-358 is
 * omitted; the two Vorchuny houses move their doors aside and omit windows.
 */
export const POSTER_MOUNTS: Readonly<Record<string, readonly PosterMount[]>> = {
  sloboda: [
    { posterId: 'postmaster', facadeId: 'sloboda-brick-92', x: 158, y: 122, w: POSTER_WIDTH, h: POSTER_HEIGHT },
    { posterId: 'lamplighter', facadeId: 'sloboda-ochre-902', x: 903, y: 122, w: POSTER_WIDTH, h: POSTER_HEIGHT },
  ],
  kryshi: [
    { posterId: 'postmaster', facadeId: 'roof-358', x: 400, y: 156, w: POSTER_WIDTH, h: POSTER_HEIGHT },
    { posterId: 'lamplighter', facadeId: 'roof-1310', x: 1353, y: 163, w: POSTER_WIDTH, h: POSTER_HEIGHT },
  ],
  vorchuny: [
    { posterId: 'postmaster', facadeId: 'square-560', x: 581, y: 118, w: POSTER_WIDTH, h: POSTER_HEIGHT },
    { posterId: 'lamplighter', facadeId: 'square-1119', x: 1138, y: 122, w: POSTER_WIDTH, h: POSTER_HEIGHT },
  ],
};

export function postersFor(levelId: string): readonly PosterMount[] {
  return POSTER_MOUNTS[levelId] ?? [];
}
