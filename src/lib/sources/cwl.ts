import { parseAmountToCents } from '../money.js';
import { parseNumbers, parseCount } from './parse.js';
import { parseWinnerRegions } from './regions.js';
import type { NormalizedDraw, PrizeTier } from './types.js';

/** 福彩列表接口的单条记录。字段一律为字符串，缺失时是空串而非 null */
export interface CwlRecord {
  code: string;
  date: string;
  red: string;
  blue: string;
  sales: string;
  poolmoney: string;
  content: string;
  prizegrades: Array<{ type: number | string; typenum: string; typemoney: string }>;
}

const NUMERIC_TIER_LABELS = ['一等奖', '二等奖', '三等奖', '四等奖', '五等奖', '六等奖', '七等奖'];

/**
 * 奖级标识在福彩内部就有两种形态：
 *   ssq / qlc / 3d  →  数字 1..7
 *   kl8             →  字符串 "x10z10"（选10中10），共 39 个奖级
 */
function tierLabel(type: number | string): string {
  const s = String(type);

  const kl8 = /^x(\d+)z(\d+)$/.exec(s);
  if (kl8) return `选${kl8[1]}中${kl8[2]}`;

  const n = Number(s);
  if (Number.isInteger(n) && n >= 1 && n <= NUMERIC_TIER_LABELS.length) {
    return NUMERIC_TIER_LABELS[n - 1]!;
  }

  return s;
}

/** "2026-08-09(日)" → "2026-08-09" */
function toIsoDate(raw: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(raw ?? '').trim());
  return m ? m[1]! : String(raw ?? '').trim();
}

export function parseCwlRecord(
  gameCode: string,
  rec: CwlRecord,
  sourceRef: string | null,
): NormalizedDraw {
  const prizeTiers: PrizeTier[] = [];

  (rec.prizegrades ?? []).forEach((g, index) => {
    const winnerCount = parseCount(g.typenum);

    // 空串表示该彩种不存在此奖级（双色球的七等奖、3D 的全部奖级），
    // 此时不写入。"0" 表示存在但零注，会走到下面正常入库。
    if (winnerCount === null) return;

    prizeTiers.push({
      tierKey: String(g.type),
      tierLabel: tierLabel(g.type),
      tierOrder: index,
      winnerCount,
      prizePerBet: parseAmountToCents(g.typemoney),
      totalPrize: null, // 福彩不提供奖级合计
    });
  });

  return {
    gameCode,
    issue: String(rec.code),
    drawDate: toIsoDate(rec.date),
    numbersMain: parseNumbers(rec.red),
    numbersSpecial: parseNumbers(rec.blue),
    salesAmount: parseAmountToCents(rec.sales),
    poolAmount: parseAmountToCents(rec.poolmoney),
    prizeTiers,
    winnerRegions: parseWinnerRegions(rec.content),
    sourceRef,
  };
}
