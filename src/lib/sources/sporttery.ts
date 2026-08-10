import { parseAmountToCents } from '../money.js';
import { parseNumbers, parseCount } from './parse.js';
import type { NormalizedDraw, PrizeTier } from './types.js';

/** 体彩列表接口的单条记录 */
export interface SportteryRecord {
  lotteryDrawNum: string;
  lotteryDrawTime: string;
  lotteryDrawResult: string;
  totalSaleAmount?: string;
  poolBalanceAfterdraw?: string;
  prizeLevelList?: Array<{
    prizeLevel: string;
    stakeCount: string;
    stakeAmount: string;
    totalPrizeamount?: string;
  }>;
}

/**
 * 体彩把开奖号码放在一个字符串里（大乐透 "03 07 12 14 26 05 11"），
 * 前区后区的分界点因彩种而异，由 mainCount 指定：大乐透 5，排列3 全部为主号码。
 *
 * 奖级 key 直接用玩法名：大乐透是 "一等奖"/"一等奖(追加)"，排列3 是 "直选"/"组选3"/"组选6"。
 * 追加奖级必须靠这个字符串区分，用数字奖等会把它和常规一等奖合并成同一主键。
 */
export function parseSportteryRecord(
  gameCode: string,
  mainCount: number,
  rec: SportteryRecord,
  sourceRef: string | null,
): NormalizedDraw {
  const all = parseNumbers(rec.lotteryDrawResult);

  const prizeTiers: PrizeTier[] = [];
  (rec.prizeLevelList ?? []).forEach((p, index) => {
    const winnerCount = parseCount(p.stakeCount);
    if (winnerCount === null) return;

    prizeTiers.push({
      tierKey: p.prizeLevel,
      tierLabel: p.prizeLevel,
      tierOrder: index,
      winnerCount,
      prizePerBet: parseAmountToCents(p.stakeAmount),
      totalPrize: parseAmountToCents(p.totalPrizeamount),
    });
  });

  return {
    gameCode,
    issue: String(rec.lotteryDrawNum),
    drawDate: String(rec.lotteryDrawTime ?? '').trim(),
    numbersMain: all.slice(0, mainCount),
    numbersSpecial: all.slice(mainCount),
    salesAmount: parseAmountToCents(rec.totalSaleAmount),
    poolAmount: parseAmountToCents(rec.poolBalanceAfterdraw),
    prizeTiers,
    winnerRegions: [], // 体彩公告不含中奖地区，PDF 里也没有
    sourceRef,
  };
}
