/** Общие типы чистой игровой логики. Ни DOM, ни Canvas, ни сети. */

export type Phase = 'playing' | 'paused' | 'won' | 'lost';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Solid extends Rect {
  kind: 'ground' | 'crate';
}

export interface OneWay extends Rect {
  kind: 'awning' | 'scaffold' | 'stone';
}

export interface WaterZone extends Rect {}

export interface LetterDef {
  id: number;
  /** Центр письма в мировых координатах. */
  x: number;
  y: number;
}

export interface CheckpointDef {
  id: number;
  /** Точка, куда встают ноги игрока. */
  x: number;
  y: number;
}

export interface LevelDef {
  width: number;
  height: number;
  timeLimit: number;
  /** Линия, ниже которой падение в воду возвращает к чекпоинту. */
  deathY: number;
  playerW: number;
  playerH: number;
  spawn: CheckpointDef;
  solids: Solid[];
  oneWays: OneWay[];
  water: WaterZone[];
  letters: LetterDef[];
  checkpoints: CheckpointDef[];
  goal: Rect;
  mailbox: { x: number; baseY: number; w: number; h: number };
}

export interface InputFrame {
  left: boolean;
  right: boolean;
  /** Кнопка прыжка удерживается. */
  jumpHeld: boolean;
  /** Фронт нажатия прыжка в этом кадре. */
  jumpPressed: boolean;
}

export type RankCode = 'S' | 'A' | 'B';

export interface RankInfo {
  code: RankCode;
  title: string;
}

export type GameEvent =
  | { type: 'jump' }
  | { type: 'land' }
  | { type: 'letter'; index: number }
  | { type: 'checkpoint'; index: number }
  | { type: 'splash'; x: number; y: number }
  | { type: 'respawn' }
  | { type: 'locked' }
  | { type: 'win'; time: number; rank: RankInfo; newBest: boolean }
  | { type: 'lose' };

export interface Snapshot {
  phase: Phase;
  /** Левый верхний угол хитбокса игрока. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  facing: 1 | -1;
  letters: number;
  totalLetters: number;
  collected: boolean[];
  timeLeft: number;
  timeLimit: number;
  elapsed: number;
  checkpoint: number;
  deaths: number;
  best: number | null;
  newBest: boolean;
  rank: RankCode | null;
  cheerTimer: number;
  hintTimer: number;
  steps: number;
}
