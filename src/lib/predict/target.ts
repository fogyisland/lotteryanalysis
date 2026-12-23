// 预测目标期号：这次预测针对的是哪一期？开奖后拿哪一期的号码来对比？
//
// 为什么需要它：
//   预测页只给出一组号码，不说清「这是哪一期的预测」——开奖后无从核对。
//   采集入库后要拿「那一期」的真实号码与预测逐号比对，期号就是唯一的锚点。
//
// 期号的构成（从真实数据反推，见 test/predict/target.test.ts）：
//   **年份前缀 + 当年开奖序号（3 位补零）**，前缀长度按彩种不同：
//     · 双色球 / 七乐彩 / 福彩3D / 快乐8 / 排列5 → 4 位年份："2026142"
//     · 大乐透 / 排列3 / 七星彩            → 2 位年份："26141"
//   跨年后序号一律从 001 重新开始（"2027001" / "27001"）。
//
// 推算方法：
//   目标开奖日 = 按开奖时间表（catalog 的 drawSchedule）算出的「下一次开奖」；
//   目标期号   = 库内最新一期的期号 + 1（同年）/ 001（跨年）。
//
// 口径与模型评测一致（src/lib/predict/version-eval.ts）：「预测针对的那一期」
// = 预测时刻之后的**第一期**开奖。

import type { Db } from '../db/client';
import { getGameDefinition, drawMomentOfToday, type LotteryDrawSchedule } from '../lottery/catalog';
import type { GameCode } from '../../../app/lib/games';
import type { PredictTarget } from './types';
import { multisetHitCount, multisetMissed } from './match';

/** 预测目标期号（类型定义在 types.ts，这里只做再导出方便引用）。 */
export type { PredictTarget };

/** 期号的结构：前缀（年份）+ 序号。 */
export interface ParsedIssue {
  prefix: string;
  seq: number;
}

/**
 * 解析期号。
 *
 * 约定：末尾 3 位是当年序号，前面是年份前缀。实测各彩种只有两种形态：
 *   · 4 位年份 + 3 位序号 = 7 位（"2026142"）
 *   · 2 位年份 + 3 位序号 = 5 位（"26141"）
 * 长度不是 5 或 7、或含非数字，一律返回 null（脏数据、期号格式变了都不猜）。
 */
export function parseIssue(issue: string): ParsedIssue | null {
  const trimmed = issue.trim();
  if (trimmed.length !== 5 && trimmed.length !== 7) return null;
  if (!/^\d+$/.test(trimmed)) return null;
  return {
    prefix: trimmed.slice(0, -3),
    seq: Number(trimmed.slice(-3)),
  };
}

/** 拼回期号：前缀 + 3 位补零序号。 */
export function formatIssue(prefix: string, seq: number): string {
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

/**
 * 下一次开奖的时刻。
 *
 * 今天开且还没到开奖时刻 → 就是今天；否则往后找，最多找 8 天
 * （覆盖「每周三开」这类最稀疏的节奏 + 缓冲）。
 */
export function nextDrawDate(
  schedule: LotteryDrawSchedule,
  now: Date,
): Date | null {
  const today = drawMomentOfToday(schedule, now);
  if (today && now.getTime() < today.getTime()) return today;

  for (let offset = 1; offset <= 8; offset++) {
    const day = new Date(now);
    day.setDate(day.getDate() + offset);
    const at = drawMomentOfToday(schedule, day);
    if (at) return at;
  }
  return null;
}

/** 本地时区的 "YYYY-MM-DD"。 */
export function formatDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 目标期号。
 *
 * · 目标日在同一年 → 最新期号的序号 + 1
 * · 目标日跨年了 → 年份前缀换成目标年份、序号回到 001
 * · 拿不到最新期号 → 返回 null（不瞎猜）
 *
 * 「同一年的前缀」怎么比：前缀宽度各彩种不同（4 位年份 / 2 位年份），
 * 所以先按目标日期算出**这一年的前缀长什么样**，再与最新期号的前缀比。
 */
export function computeTargetIssue(
  latestIssue: string | null,
  targetDate: Date,
): string | null {
  if (!latestIssue) return null;
  const parsed = parseIssue(latestIssue);
  if (!parsed) return null;

  const targetPrefix = yearPrefixFor(parsed.prefix, targetDate);
  if (targetPrefix === null) return null;

  if (parsed.prefix === targetPrefix) {
    return formatIssue(parsed.prefix, parsed.seq + 1);
  }
  // 跨年：年份前缀换成目标年份，序号从 001 开始
  return formatIssue(targetPrefix, 1);
}

/**
 * 目标日那一年，期号前缀应该长什么样。
 *
 * 前缀是 4 位年份 → 用目标年份（"2027"）；是 2 位 → 取目标年份的后 2 位（"27"）。
 */
function yearPrefixFor(prefix: string, targetDate: Date): string | null {
  const targetYear = String(targetDate.getFullYear());
  if (prefix.length === 4) return targetYear;
  if (prefix.length === 2) return targetYear.slice(-2);
  return null;
}

/** 解析 "YYYY-MM-DD"（或带时间）为本地日期。 */
function parseDateKey(value: string): Date | null {
  const [year, month, day] = String(value).slice(0, 10).split('-').map(Number);
  if (![year, month, day].every((n) => n !== undefined && Number.isFinite(n))) return null;
  return new Date(year!, month! - 1, day!);
}

/** 从 from 的次日数到 to（含）之间有几个开奖日。 */
function countDrawDays(schedule: LotteryDrawSchedule, from: Date, to: Date): number {
  let count = 0;
  const cursor = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  for (let i = 0; i < 400 && cursor.getTime() < end.getTime(); i++) {
    cursor.setDate(cursor.getDate() + 1);
    if (schedule.drawDays === null || schedule.drawDays.includes(cursor.getDay())) count++;
  }
  return count;
}

/**
 * 基于最新一期推算目标期号，按**开奖日间隔**而不是简单 +1。
 *
 * 为什么不能只 +1：最新一期入库后，当天这期可能已经开奖但还没采到。
 * 此时 `nextDrawDate` 会给出再下一期（今天这期已过），而「最新期号 + 1」
 * 恰好是今天那期 —— 期号和开奖日错开一期，后续补采会把预测错配到预测之前
 * 已开出的期。按开奖日数出「最新期之后还有几期」即可对齐。
 *
 * 跨年时按目标年份从 1 月 1 日（含）数到目标日。
 */
export function computeTargetIssueAfter(
  latestIssue: string | null,
  latestDrawDate: string,
  targetDate: Date,
  schedule: LotteryDrawSchedule,
): string | null {
  if (!latestIssue) return null;
  const parsed = parseIssue(latestIssue);
  if (!parsed) return null;

  const targetPrefix = yearPrefixFor(parsed.prefix, targetDate);
  if (targetPrefix === null) return null;

  const latestDay = parseDateKey(latestDrawDate);
  if (!latestDay) return computeTargetIssue(latestIssue, targetDate);

  if (parsed.prefix === targetPrefix) {
    const delta = Math.max(1, countDrawDays(schedule, latestDay, targetDate));
    return formatIssue(parsed.prefix, parsed.seq + delta);
  }
  const dayBeforeYear = new Date(targetDate.getFullYear() - 1, 11, 31);
  const delta = Math.max(1, countDrawDays(schedule, dayBeforeYear, targetDate));
  return formatIssue(targetPrefix, delta);
}

/**
 * 算某个彩种的预测目标期号（查库 + 推算）。
 *
 * 查不到数据（还没采过这个彩种）时返回 null —— 调用方据此不显示期号，
 * 而不是显示一个编出来的号。
 */
export async function resolvePredictTarget(
  db: Db,
  gameCode: GameCode,
  now: Date = new Date(),
): Promise<PredictTarget | null> {
  const def = getGameDefinition(gameCode);
  if (!def) return null;

  const [rows] = await db.query(
    `SELECT issue, draw_date
       FROM draws
      WHERE game_code = ?
      ORDER BY draw_date DESC
      LIMIT 1`,
    [gameCode],
  );
  const latest = (rows as Array<{ issue: string; draw_date: string }>)[0];
  if (!latest) return null;

  const targetAt = nextDrawDate(def.drawSchedule, now);
  if (!targetAt) return null;

  const issue = computeTargetIssueAfter(
    latest.issue,
    latest.draw_date,
    targetAt,
    def.drawSchedule,
  );
  if (!issue) return null;

  return {
    issue,
    drawDate: formatDate(targetAt),
    latestIssue: latest.issue,
    latestDrawDate: latest.draw_date,
  };
}

/** 某期开奖的真实号码（对比用）。查不到返回 null。 */
export interface DrawForCompare {
  issue: string;
  drawDate: string;
  numbersMain: number[];
  numbersSpecial: number[];
}

/** 取某彩种某一期的开奖号码；该期还没入库时返回 null。 */
export async function getDrawForCompare(
  db: Db,
  gameCode: GameCode,
  issue: string,
): Promise<DrawForCompare | null> {
  const [rows] = await db.query(
    `SELECT issue, draw_date, numbers_main, numbers_special
       FROM draws
      WHERE game_code = ? AND issue = ?
      LIMIT 1`,
    [gameCode, issue],
  );
  const row = (rows as Array<{
    issue: string;
    draw_date: string;
    numbers_main: string;
    numbers_special: string;
  }>)[0];
  if (!row) return null;

  return {
    issue: row.issue,
    drawDate: row.draw_date,
    numbersMain: parseNumbers(row.numbers_main),
    numbersSpecial: parseNumbers(row.numbers_special),
  };
}

/** 批量取若干期的开奖号码（历史列表一次查完）。 */
export async function getDrawsForCompare(
  db: Db,
  gameCode: GameCode,
  issues: string[],
): Promise<Map<string, DrawForCompare>> {
  const out = new Map<string, DrawForCompare>();
  const unique = [...new Set(issues.filter((issue) => issue.length > 0))];
  if (unique.length === 0) return out;

  const placeholders = unique.map(() => '?').join(', ');
  const [rows] = await db.query(
    `SELECT issue, draw_date, numbers_main, numbers_special
       FROM draws
      WHERE game_code = ? AND issue IN (${placeholders})`,
    [gameCode, ...unique],
  );
  for (const row of rows as Array<{
    issue: string;
    draw_date: string;
    numbers_main: string;
    numbers_special: string;
  }>) {
    out.set(row.issue, {
      issue: row.issue,
      drawDate: row.draw_date,
      numbersMain: parseNumbers(row.numbers_main),
      numbersSpecial: parseNumbers(row.numbers_special),
    });
  }
  return out;
}

/** 解析 numbers_* 列（JSON 数组）。脏数据按空数组处理。 */
function parseNumbers(value: unknown): number[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => Number(item)).filter((item) => Number.isFinite(item));
  } catch {
    return [];
  }
}

/** 预测与实际号码的对比结果。 */
export interface PredictionComparison {
  /** 命中的主号个数。 */
  mainHits: number;
  /** 主号总数（预测组合的号码个数）。 */
  mainTotal: number;
  /** 特别号是否命中（无特别号或没预测时为 null）。 */
  specialHit: boolean | null;
  /** 实际号码里没被预测覆盖的主号。 */
  missedMain: number[];
}

/**
 * 对比预测与实际开奖号码。
 *
 * 用 Top1 组合（第一组推荐）对比 —— 与模型评测的口径一致。
 */
export function comparePrediction(
  predictedMain: number[],
  predictedSpecial: number[],
  actual: DrawForCompare,
): PredictionComparison {
  const mainTotal = predictedMain.length;
  // 多重集比对：数字型彩种走组选，命中数要算重复位（组选3 的「1 1 2」）。
  const mainHits = multisetHitCount(predictedMain, actual.numbersMain);
  const specialHit = predictedSpecial.length > 0
    ? predictedSpecial.some((num) => actual.numbersSpecial.includes(num))
    : null;
  const missedMain = multisetMissed(predictedMain, actual.numbersMain);
  return { mainHits, mainTotal, specialHit, missedMain };
}
