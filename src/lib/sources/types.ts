import type { WinnerRegion } from './regions';

export type { WinnerRegion };

export interface PrizeTier {
  /** 源的原始奖级标识：ssq 为 "1"，kl8 为 "x10z10"，dlt 为 "一等奖(追加)"，pl3 为 "直选" */
  tierKey: string;
  /** 人类可读名称，用于展示 */
  tierLabel: string;
  /** 该奖级在源数组中的下标。唯一对所有源都成立的排序依据 */
  tierOrder: number;
  winnerCount: number;
  /** 单注奖金，单位分 */
  prizePerBet: number | null;
  /** 该奖级奖金合计，单位分。福彩不提供，为 null */
  totalPrize: number | null;
}

export interface NormalizedDraw {
  gameCode: string;
  issue: string;
  /** YYYY-MM-DD */
  drawDate: string;
  numbersMain: string[];
  numbersSpecial: string[];
  /** 单位分 */
  salesAmount: number | null;
  /** 单位分 */
  poolAmount: number | null;
  prizeTiers: PrizeTier[];
  winnerRegions: WinnerRegion[];
  /** 指向 data/raw/ 下的存档文件，便于追溯每一行的来源 */
  sourceRef: string | null;
}

export interface GameMeta {
  code: string;
  name: string;
  source: 'cwl' | 'sporttery' | 'zhcw';
}

export interface FetchOptions {
  /** 从 data/raw 存档重建，不发起网络请求 */
  replay?: boolean;
  delayMs?: number;
  /** 来自 server action 的 --batch-id；registry 据此把 raw 写入 {game}/{batchId}/ */
  batchId?: string;
  /**
   * 本次最多抓取的期数（按源返回顺序，通常是最新在前）。
   * 历史数据由 ZIP 备份导入，日常采集只需补齐最近几期；
   * replay 模式忽略该限制，用于从存档完整重建。
   */
  maxDraws?: number;
}

export interface LotterySource extends GameMeta {
  fetchAll(opts?: FetchOptions): AsyncIterable<NormalizedDraw>;
}
