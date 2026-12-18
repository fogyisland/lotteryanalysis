// src/lib/analysis/frequency.ts
import type { Db } from '../db/client';
import { getTrustedHistoryFrom } from '../lottery/catalog';

export interface NumberFrequency {
  number: string;
  count: number;
  last_seen: string | null;
}

/** 号码闭区间 [min, max]。 */
export interface NumberRange {
  min: number;
  max: number;
}

/** 主号 + 特别号一次查完的结果；没有特别号的彩种 special 为 null。 */
export interface NumberFrequencyPair {
  main: NumberFrequency[];
  special: NumberFrequency[] | null;
}

/** 可以统计频次的号码列：主号码或特别号码 */
type NumberColumn = 'numbers_main' | 'numbers_special';

/** 列名白名单：拼进 SQL 的列名只可能来自这里，不接受任何外部输入。 */
const COLUMN_SQL: Record<NumberColumn, string> = {
  numbers_main: 'numbers_main',
  numbers_special: 'numbers_special',
};

/** 一行开奖里参与统计的原始列（按需选取，所以列都是可选的）。 */
type NumberRow = Record<string, string> & { draw_date: string };

/**
 * 读出该彩种的号码列（按开奖日期倒序，最新在前）。
 *
 * 彩种目录里标了「可信历史起点」的（大乐透 2014-01-01、七星彩 2020-10-11），
 * 更早的开奖数据已知有系统性号码偏差 —— 把它算进频次，会让「冷热」结论失真。
 *
 * ⚠ 这是**全历史扫描**（频次统计本身就要看全部历史）。主号与特别号需要分开
 * 统计，所以调用方应该用 `numberFrequencies` 一次把两列都取回来，而不是
 * 分别调 `mainNumberFrequency` / `specialNumberFrequency` 各扫一遍。
 */
async function loadNumberRows(
  db: Db,
  code: string,
  columns: readonly NumberColumn[],
): Promise<NumberRow[]> {
  const trustedFrom = getTrustedHistoryFrom(code);
  const selectList = columns.map((column) => COLUMN_SQL[column]).join(', ');
  const [rows] = await db.query(
    `SELECT ${selectList}, draw_date FROM draws
      WHERE game_code = ?${trustedFrom ? ' AND draw_date >= ?' : ''}
      ORDER BY draw_date DESC`,
    trustedFrom ? [code, trustedFrom] : [code],
  );
  return rows as NumberRow[];
}

/**
 * 按号码区间统计某一列的频次。
 *
 * 关键不变量（与旧实现一致）：
 *   - 累加所有期指定列的号码；同一期里重复出现的号码按出现次数累加
 *   - 号码范围限定 [min, max]，超出范围忽略（保险，理论不应出现）
 *   - last_seen 取最新 draw_date（draws 按 draw_date DESC 查入，首次写入即最新）
 *   - 输出按号码数字升序，号码统一补零到两位
 *
 * 数据源的补零并不统一（福彩是 "05"，体彩七星彩是 "5"），所以先转成数值再
 * 落到「号码 - min」的下标桶里，两种写法都能落到同一个桶。
 */
function countColumn(
  rows: readonly NumberRow[],
  column: NumberColumn,
  min: number,
  max: number,
): NumberFrequency[] {
  const size = Math.max(0, max - min + 1);
  const counts = new Array<number>(size).fill(0);
  const lastSeen = new Array<string | null>(size).fill(null);

  for (const row of rows) {
    const raw = row[column];
    if (typeof raw !== 'string') continue;

    let nums: unknown;
    try {
      nums = JSON.parse(raw);
    } catch (error) {
      // 一行脏数据（号码列不是合法 JSON）不该让整页 500：记一条日志、跳过这一期。
      console.error(
        `[frequency] ${column} 不是合法 JSON，已跳过这一期（draw_date=${row.draw_date}）：`,
        error,
      );
      continue;
    }
    if (!Array.isArray(nums)) continue;

    for (const num of nums) {
      if (typeof num !== 'string' && typeof num !== 'number') continue;
      const value = Number(num);
      if (!Number.isInteger(value) || value < min || value > max) continue;
      const index = value - min;
      counts[index]!++;
      if (lastSeen[index] === null) lastSeen[index] = row.draw_date;
    }
  }

  const result: NumberFrequency[] = [];
  for (let index = 0; index < size; index++) {
    result.push({
      number: String(min + index).padStart(2, '0'),
      count: counts[index]!,
      last_seen: lastSeen[index]!,
    });
  }
  return result;
}

/**
 * 主号 + 特别号频次，**一次查询**取回两列。
 *
 * 号码分析页两个都要；分开调会把这个彩种的全部历史扫两遍。
 *
 * `special` 为 null 表示该彩种没有特别号码（3D / 快乐8 / 排列3 / 排列5），
 * 此时只取主号列、结果里 special 也为 null。
 */
export async function numberFrequencies(
  db: Db,
  code: string,
  main: NumberRange,
  special: NumberRange | null,
): Promise<NumberFrequencyPair> {
  const columns: NumberColumn[] = special
    ? ['numbers_main', 'numbers_special']
    : ['numbers_main'];
  const rows = await loadNumberRows(db, code, columns);
  return {
    main: countColumn(rows, 'numbers_main', main.min, main.max),
    special: special ? countColumn(rows, 'numbers_special', special.min, special.max) : null,
  };
}

/**
 * 主号码频次统计（只取主号列）。
 *
 * `min` / `max` 是主号闭区间，来自彩票目录（src/lib/lottery/catalog.ts）：
 *   双色球 1–33、七乐彩 1–30、快乐8 1–80、大乐透 1–35、
 *   3D/排列3/排列5/七星彩 0–9。
 *
 * 数字型彩种的 0 是合法号码，必须由调用方把 min 传成 0——早期版本在这里
 * 写死 min = 1，导致 3D/排列3/排列5/七星彩的 0 从来没被统计过。
 */
export async function mainNumberFrequency(
  db: Db,
  code: string,
  min: number,
  max: number,
): Promise<NumberFrequency[]> {
  const rows = await loadNumberRows(db, code, ['numbers_main']);
  return countColumn(rows, 'numbers_main', min, max);
}

/**
 * 特别号码频次统计（双色球蓝球 1-16 / 大乐透后区 1-12 / 七乐彩特别号 1-30 / 七星彩末位 0-14）。
 * 与主号码分开统计：特别号是独立的一次摇奖，混进主号池会扭曲冷热分布。
 */
export async function specialNumberFrequency(
  db: Db,
  code: string,
  specialMin: number,
  specialMax: number,
): Promise<NumberFrequency[]> {
  const rows = await loadNumberRows(db, code, ['numbers_special']);
  return countColumn(rows, 'numbers_special', specialMin, specialMax);
}
