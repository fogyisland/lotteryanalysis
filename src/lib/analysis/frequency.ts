// src/lib/analysis/frequency.ts
import type { Db } from '../db/client';

export interface NumberFrequency {
  number: string;
  count: number;
  last_seen: string | null;
}

/**
 * 主号码频次统计。号码以 TEXT 存储，前导零（如 "02"）会被保留。
 * mainMax 决定号码范围（双色球 33 / 3D 10 / 七乐彩 30 / 快乐8 80 / 大乐透 35 / 排列3 10 / 排列5 10 / 七星彩 14）。
 *
 * 关键不变量：
 *   - 累加所有期的主号码
 *   - 号码范围限定 [1, mainMax]，超出范围忽略（保险，理论不应出现）
 *   - last_seen 取最新 draw_date（draws 按 draw_date DESC 查入，首次写入即最新）
 *   - 输出按号码数字升序
 */
export async function mainNumberFrequency(db: Db, code: string, mainMax: number): Promise<NumberFrequency[]> {
  const [rows] = await db.query(
    `SELECT numbers_main, draw_date FROM draws WHERE game_code = ? ORDER BY draw_date DESC`,
    [code],
  );
  const rowArr = rows as Array<{ numbers_main: string; draw_date: string }>;

  const counts = new Map<string, { count: number; last_seen: string | null }>();
  for (let n = 1; n <= mainMax; n++) {
    counts.set(String(n).padStart(2, '0'), { count: 0, last_seen: null });
  }

  for (const r of rowArr) {
    const nums: string[] = JSON.parse(r.numbers_main);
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