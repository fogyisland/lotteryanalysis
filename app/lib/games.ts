/**
 * 彩种元数据——主号码范围由玩法规则决定，不随数据源变化。
 * 用于号码频次图、走势图等可视化页面。
 */
export type GameCode = 'ssq' | '3d' | 'qlc' | 'kl8' | 'dlt' | 'pl3' | 'pl5' | 'qxc';

/** 发行机构 */
export type GameCategory = '福彩' | '体彩';

export interface GameMeta {
  code: string;
  name: string;
  category: GameCategory;
  /** 主号码范围上限（如双色球 33、排列5 10）。快乐8 是 1-80 */
  mainMax: number;
  hasSpecial: boolean;
  /** 主号码个数 */
  mainCount: number;
}

export const GAMES: GameMeta[] = [
  { code: 'ssq', name: '双色球',     category: '福彩', mainMax: 33, hasSpecial: true,  mainCount: 6 },
  { code: '3d',  name: '福彩3D',     category: '福彩', mainMax: 10, hasSpecial: false, mainCount: 3 },
  { code: 'qlc', name: '七乐彩',     category: '福彩', mainMax: 30, hasSpecial: true,  mainCount: 7 },
  { code: 'kl8', name: '快乐8',      category: '福彩', mainMax: 80, hasSpecial: false, mainCount: 20 },
  { code: 'dlt', name: '超级大乐透', category: '体彩', mainMax: 35, hasSpecial: true,  mainCount: 5 },
  { code: 'pl3', name: '排列3',      category: '体彩', mainMax: 10, hasSpecial: false, mainCount: 3 },
  { code: 'pl5', name: '排列5',      category: '体彩', mainMax: 10, hasSpecial: false, mainCount: 5 },
  { code: 'qxc', name: '七星彩',     category: '体彩', mainMax: 14, hasSpecial: true,  mainCount: 6 },
];

export function getGameMeta(code: string): GameMeta | undefined {
  return GAMES.find((g) => g.code === code);
}
