// src/lib/analysis/frequency.ts
import type { Db } from '../db/client';
import { getTrustedHistoryFrom } from '../lottery/catalog';

export interface NumberFrequency {
  number: string;
  count: number;
  last_seen: string | null;
}

/** 可以统计频次的号码列：主号码或特别号码 */
type NumberColumn = 'numbers_main' | 'numbers_special';

/**
 * 号码频次统计的通用实现。号码以 TEXT 存储，前导零（如 "02"）会被保留。
 *
 * 关键不变量：
 *   - 累加所有期指定列的号码（`numbers_main` 或 `numbers_special`）
 *   - 号码范围限定 [min, max]，超出范围忽略（保险，理论不应出现）
 *   - last_seen 取最新 draw_date（draws 按 draw_date DESC 查入，首次写入即最新）
 *   - 输出按号码数字升序
 *
 * 数据源的补零并不统一（福彩是 "05"，体彩七星彩是 "5"），所以入库前先
 * `padStart(2, '0')` 再查表，两种写法都能落到同一个桶里。
 */
async function numberFrequency(
  db: Db,
  code: string,
  column: NumberColumn,
  min: number,
  max: number,
): Promise<NumberFrequency[]> {
  // 彩种目录里标了「可信历史起点」的（大乐透 2014-01-01），更早的开奖数据
  // 已知有系统性号码偏差 —— 把它算进频次，会让「冷热」结论失真。
  const trustedFrom = getTrustedHistoryFrom(code);
  const [rows] = await db.query(
    `SELECT ${column} AS nums, draw_date FROM draws
      WHERE game_code = ?${trustedFrom ? ' AND draw_date >= ?' : ''}
      ORDER BY draw_date DESC`,
    trustedFrom ? [code, trustedFrom] : [code],
  );
  const rowArr = rows as Array<{ nums: string; draw_date: string }>;

  const counts = new Map<string, { count: number; last_seen: string | null }>();
  for (let n = min; n <= max; n++) {
    counts.set(String(n).padStart(2, '0'), { count: 0, last_seen: null });
  }

  for (const r of rowArr) {
    const nums: string[] = JSON.parse(r.nums);
    for (const num of nums) {
      const key = String(num).padStart(2, '0');
      const cell = counts.get(key);
      if (!cell) continue;
      cell.count++;
      if (cell.last_seen === null) cell.last_seen = r.draw_date;
    }
  }

  return [...counts.entries()]
    .map(([number, v]) => ({ number, count: v.count, last_seen: v.last_seen }))
    .sort((a, b) => Number(a.number) - Number(b.number));
}

/**
 * 主号码频次统计。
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
  return numberFrequency(db, code, 'numbers_main', min, max);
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
  return numberFrequency(db, code, 'numbers_special', specialMin, specialMax);
}
