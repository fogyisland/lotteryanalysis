import { parseAmountToCents } from '../money.js';
import { parseNumbers, parseCount } from './parse.js';
import type { NormalizedDraw, PrizeTier } from './types.js';

/**
 * 中彩网（zhcw）单条记录。
 *
 * 与 cwl 相比的差异：
 *   - 号码用空格分隔而不是逗号（parseNumbers 已经兼容两种）
 *   - 金额不带小数点（"583235682" 而非 "583235682.00"），仍走 parseAmountToCents
 *   - 奖级使用 awardEtc（数字）+ remark（中文名）双字段
 *   - 完全没有中奖地区字段，故 winnerRegions 恒为空
 */
export interface ZhcwWinnerDetail {
  awardEtc: string;
  baseBetWinner: {
    remark: string;
    awardNum: string;
    awardMoney: string;
    totalMoney: string;
  };
}

export interface ZhcwRecord {
  issue: string;
  openTime: string;
  frontWinningNum: string;
  backWinningNum: string;
  saleMoney: string;
  prizePoolMoney: string;
  winnerDetails?: ZhcwWinnerDetail[];
}

export function parseZhcwRecord(
  gameCode: string,
  rec: ZhcwRecord,
  sourceRef: string | null,
): NormalizedDraw {
  const prizeTiers: PrizeTier[] = [];

  (rec.winnerDetails ?? []).forEach((g, index) => {
    const winnerCount = parseCount(g.baseBetWinner.awardNum);
    // 空串视作「该彩种/期次不提供此奖级」（3D 整段 awardNum 都为空），
    // 与 cwl 行为保持一致；"0" 则保留为「零注开出」。
    if (winnerCount === null) return;

    prizeTiers.push({
      tierKey: g.awardEtc,
      tierLabel: g.baseBetWinner.remark,
      tierOrder: index,
      winnerCount,
      prizePerBet: parseAmountToCents(g.baseBetWinner.awardMoney),
      totalPrize: null, // zhcw 总留空
    });
  });

  return {
    gameCode,
    issue: String(rec.issue),
    drawDate: String(rec.openTime ?? '').trim(),
    numbersMain: parseNumbers(rec.frontWinningNum),
    numbersSpecial: parseNumbers(rec.backWinningNum),
    salesAmount: parseAmountToCents(rec.saleMoney),
    poolAmount: parseAmountToCents(rec.prizePoolMoney),
    prizeTiers,
    winnerRegions: [],
    sourceRef,
  };
}

/**
 * zhcw 的翻页有个坑：pageNum 超过总页数时，接口不返回空数组，
 * 而是返回最后一页。所以不能用「本页 0 条」作为终止条件，
 * 必须比对「响应的 pageNum」与「请求的 pageNum」。
 *
 * 返回 true 表示已读到末页，下一页起不再请求。
 */
export function isZhcwLastPage(args: { requestedPage: number; response: { pageNum?: string | number } }): boolean {
  const resp = args.response.pageNum;
  if (resp === undefined || resp === null) return false;
  return Number(resp) < args.requestedPage;
}
