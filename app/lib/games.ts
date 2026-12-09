/**
 * 彩种元数据——主号码范围由玩法规则决定，不随数据源变化。
 * 用于号码频次图、走势图等可视化页面。
 */
export type GameCode = 'ssq' | '3d' | 'qlc' | 'kl8' | 'dlt' | 'pl3' | 'pl5' | 'qxc';

/** 发行机构 */
export type GameCategory = '福彩' | '体彩';

/** 特别号码（双色球蓝球 / 大乐透后区 / 七乐彩特别号 / 七星彩末位）的取值范围。 */
export interface SpecialRange {
  /** 最小值：七星彩末位可以是 0，其余彩种从 1 开始 */
  min: number;
  max: number;
}

export interface GameMeta {
  code: string;
  name: string;
  category: GameCategory;
  /** 主号码范围上限（如双色球 33、排列5 10）。快乐8 是 1-80 */
  mainMax: number;
  hasSpecial: boolean;
  /** 主号码个数 */
  mainCount: number;
  /** 特别号码范围；无特别号的彩种为空 */
  specialRange?: SpecialRange;
  /** 特别号码的称呼（双色球蓝球 / 大乐透后区…），用于界面文案 */
  specialLabel?: string;
}

export const GAMES: GameMeta[] = [
  {
    code: 'ssq', name: '双色球', category: '福彩', mainMax: 33, hasSpecial: true, mainCount: 6,
    specialRange: { min: 1, max: 16 }, specialLabel: '蓝球',
  },
  { code: '3d',  name: '福彩3D',     category: '福彩', mainMax: 10, hasSpecial: false, mainCount: 3 },
  {
    code: 'qlc', name: '七乐彩', category: '福彩', mainMax: 30, hasSpecial: true, mainCount: 7,
    specialRange: { min: 1, max: 30 }, specialLabel: '特别号',
  },
  { code: 'kl8', name: '快乐8',      category: '福彩', mainMax: 80, hasSpecial: false, mainCount: 20 },
  {
    code: 'dlt', name: '超级大乐透', category: '体彩', mainMax: 35, hasSpecial: true, mainCount: 5,
    specialRange: { min: 1, max: 12 }, specialLabel: '后区',
  },
  { code: 'pl3', name: '排列3',      category: '体彩', mainMax: 10, hasSpecial: false, mainCount: 3 },
  { code: 'pl5', name: '排列5',      category: '体彩', mainMax: 10, hasSpecial: false, mainCount: 5 },
  {
    code: 'qxc', name: '七星彩', category: '体彩', mainMax: 14, hasSpecial: true, mainCount: 6,
    specialRange: { min: 0, max: 14 }, specialLabel: '特别号',
  },
];

export function getGameMeta(code: string): GameMeta | undefined {
  return GAMES.find((g) => g.code === code);
}

/** 特别号码称呼，缺失时回落到通用文案 */
export function getSpecialLabel(code: string): string {
  return getGameMeta(code)?.specialLabel ?? '特别号码';
}
