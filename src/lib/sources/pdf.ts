import { parseAmountToCents } from '../money.js';
import type { NormalizedDraw, PrizeTier } from './types.js';

/**
 * 体彩公告 PDF 的文本模式（实测 pl5/qxc 一致）：
 *
 *   中国体育彩票{pl5/qxc}
 *   第{issue}期开奖公告
 *
 *   开奖日期：YYYY年M月D日
 *   本期全国销售金额：N[,N.NN]元
 *   本期开奖号码：A B C D E [ + S]
 *
 *   本期中奖情况
 *
 *   奖级\n中奖注数\n单注奖金\n应派奖金合计
 *   {tier}\n{count}注\n{prize}元\n{total}元
 *   ...
 *   合计\n{count}注\n---\n{total}元
 *   {pool}元奖金滚入下期奖池。
 *   本期兑奖截止日为YYYY年M月D日，...
 *   开奖信息查询网站：...
 */

const TIER_LABELS = ['一等奖', '二等奖', '三等奖', '四等奖', '五等奖', '六等奖', '七等奖'];

function parseChineseDate(raw: string): string {
  const m = /(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(raw);
  if (!m) return '';
  const [, y, mo, d] = m;
  return `${y}-${mo!.padStart(2, '0')}-${d!.padStart(2, '0')}`;
}


/**
 * 行内金额形如 "20,495,430元" 或 "20,736,070.14元"，统一归一为「分」。
 * 失败返回 null 而非抛错：单期解析错误不应中断整批采集。
 */
function parseYuanToCents(raw: string): number | null {
  const m = /([\d,]+(?:\.\d+)?)\s*元/.exec(raw);
  if (!m) return null;
  return parseAmountToCents(m[1]!);
}

/**
 * 行内中奖注数形如 "50注" / "1,274注"，去掉「注」并去千分位。
 * "0注" 也算正常值，不能返回 null（cwl 同样要求保留 0）。
 */
function parseZhuCount(raw: string): number | null {
  const m = /([\d,]+)注/.exec(raw);
  if (!m) return null;
  const s = m[1]!.replace(/,/g, '');
  if (!/^\d+$/.test(s)) return null;
  return Number(s);
}

/** "6 2 0 2 3" / "6 2 5 0 3 3 + 6" → 主号码 + 特别号 */
function parseDrawNumbers(raw: string): { main: string[]; special: string[] } {
  const cleaned = raw.replace(/^[^：:]*[：:]/, '').trim();
  const [mainPart = '', specialPart = ''] = cleaned.split('+').map((s) => s.trim());
  const main = mainPart.split(/\s+/).filter(Boolean);
  const special = specialPart ? specialPart.split(/\s+/).filter(Boolean) : [];
  return { main, special };
}

/**
 * 把「奖级 + 注数 + 奖金 + 应派」四个相邻行解析成一条 PrizeTier。
 * "---" 表示该奖级奖金未定（一等奖空开或七等奖浮动），prizePerBet 留空。
 */
function parseTierBlock(
  label: string,
  countLine: string,
  prizeLine: string,
  totalLine: string,
  tierOrder: number,
): PrizeTier | null {
  if (label === '合计') return null; // 合计行不是独立奖级

  const count = parseZhuCount(countLine);
  if (count === null) return null;

  const tierIndex = TIER_LABELS.indexOf(label);
  const tierKey = tierIndex >= 0 ? String(tierIndex + 1) : label;

  const isUnset = /^\s*---\s*$/.test(prizeLine);
  return {
    tierKey,
    tierLabel: label,
    tierOrder,
    winnerCount: count,
    prizePerBet: isUnset ? null : parseAmountToCents(prizeLine.replace(/元.*$/, '')),
    totalPrize: parseAmountToCents(totalLine.replace(/元.*$/, '')),
  };
}

/** 按行切片文本，方便解析「标签行 + 数据行」成对结构 */
function lineSlice(text: string): string[] {
  return text.split(/\r?\n/).map((s) => s.trim());
}

function parseCommon(text: string, gameCode: string, expectedTiers: number, sourceRef: string | null): NormalizedDraw | null {
  // pdfjs-dist 在字段之间插入大量「单空格」分隔行，trim 后变空串。
  // 奖级表头本身是 4 个字段（奖级/中奖注数/单注奖金/应派奖金合计），
  // 后续每个奖级也是 4 个字段——只要先去掉空行，剩下的就是干净列表。
  const lines = lineSlice(text).filter((l) => l !== '');

  const titleIdx = lines.findIndex((l) => l.startsWith('第') && l.includes('期'));
  if (titleIdx < 0) return null;
  const issueMatch = /第(\d+)期/.exec(lines[titleIdx]!);
  if (!issueMatch) return null;

  const dateLine = lines.find((l) => l.includes('开奖日期')) ?? '';
  const salesLine = lines.find((l) => l.includes('全国销售金额')) ?? '';
  const numbersLine = lines.find((l) => l.includes('开奖号码')) ?? '';

  // 奖级块：定位「应派奖金合计」表头，然后按 4 行一组解析。
  const tableHeader = lines.findIndex((l) => l === '应派奖金合计');
  const tiers: PrizeTier[] = [];
  if (tableHeader > 0) {
    let i = tableHeader + 1;
    let order = 0;
    while (i + 3 < lines.length) {
      const label = lines[i]!;
      if (label === '合计' || !TIER_LABELS.includes(label)) break;
      const tier = parseTierBlock(label, lines[i + 1]!, lines[i + 2]!, lines[i + 3]!, order++);
      if (tier) tiers.push(tier);
      i += 4;
      if (tiers.length >= expectedTiers) break;
    }
  }

  const poolLine = lines.find((l) => /[\d.]+元奖金滚入下期奖池/.test(l)) ?? '';

  const { main, special } = parseDrawNumbers(numbersLine);

  return {
    gameCode,
    issue: issueMatch[1]!,
    drawDate: parseChineseDate(dateLine),
    numbersMain: main,
    numbersSpecial: special,
    salesAmount: parseYuanToCents(salesLine),
    poolAmount: parseYuanToCents(poolLine),
    prizeTiers: tiers,
    winnerRegions: [],
    sourceRef,
  };
}

export function parsePl5Pdf(text: string, sourceRef: string | null): NormalizedDraw {
  const got = parseCommon(text, 'pl5', 1, sourceRef);
  if (!got) throw new Error('pl5 PDF 解析失败：未找到期号');
  return got;
}

export function parseQxcPdf(text: string, sourceRef: string | null): NormalizedDraw {
  const got = parseCommon(text, 'qxc', 6, sourceRef);
  if (!got) throw new Error('qxc PDF 解析失败：未找到期号');
  return got;
}
