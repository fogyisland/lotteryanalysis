// 随机性体检的**彩种隔离**：8 个彩种号码范围与玩法都不同，
// 评估必须逐彩种做 —— 把别的彩种的期数混进来就是错的。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { getRandomnessReport } from '../../src/lib/lottery/randomness';

async function insertDraws(
  gameCode: string,
  issue: string,
  count: number,
  pick: (index: number) => number[],
): Promise<void> {
  const pool = getTestPool();
  // 一次批量插入：逐条 INSERT 在网络往返下要几十秒。
  const values: string[] = [];
  const params: unknown[] = [];
  for (let i = 0; i < count; i++) {
    values.push('(?, ?, ?, ?, \'[]\', NOW())');
    params.push(
      gameCode,
      `${issue}${String(i).padStart(3, '0')}`,
      `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
      JSON.stringify(pick(i)),
    );
  }
  await pool.query(
    `INSERT INTO draws (game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
     VALUES ${values.join(', ')}`,
    params,
  );
}

beforeEach(async () => {
  const pool = getTestPool();
  await truncateAllTables(pool);
  // draws.game_code 有外键指向 games.code → 先把彩种建出来
  for (const [code, name] of [['ssq', '双色球'], ['3d', '福彩3D']] as const) {
    await pool.query(
      "INSERT IGNORE INTO games (code, name, source) VALUES (?, ?, 'test')",
      [code, name],
    );
  }
});

describe('彩种隔离', () => {
  it('只统计本彩种的期数（别的彩种的数据不参与）', async () => {
    // 双色球 120 期，每期 6 个号（1–33）
    await insertDraws('ssq', '2026', 120, (i) => [
      (i % 33) + 1, ((i + 5) % 33) + 1, ((i + 11) % 33) + 1,
      ((i + 17) % 33) + 1, ((i + 23) % 33) + 1, ((i + 29) % 33) + 1,
    ]);
    // 3D 另有 500 期（0–9，每期 3 个号）—— 不该被算进双色球的检验
    await insertDraws('3d', '2026', 500, (i) => [i % 10, (i + 3) % 10, (i + 7) % 10]);

    const report = await getRandomnessReport(getTestPool(), 'ssq');
    expect(report).not.toBeNull();
    expect(report!.totalDraws).toBe(120);        // 只有双色球的 120 期
    expect(report!.cells).toBe(33);               // 双色球主号 1–33
    expect(report!.pickPerDraw).toBe(6);
    expect(report!.mainMin).toBe(1);
    expect(report!.mainMax).toBe(33);
  });

  it('3D 的号码范围与双色球不同，检验口径也不同', async () => {
    await insertDraws('3d', '2026', 120, (i) => [i % 10, (i + 3) % 10, (i + 7) % 10]);

    const report = await getRandomnessReport(getTestPool(), '3d');
    expect(report).not.toBeNull();
    expect(report!.totalDraws).toBe(120);
    expect(report!.cells).toBe(10);     // 3D 主号 0–9
    expect(report!.pickPerDraw).toBe(3);
    expect(report!.mainMin).toBe(0);
    expect(report!.mainMax).toBe(9);
  });

  it('样本太少 → 不给结论（返回 null）', async () => {
    await insertDraws('ssq', '2026', 10, (i) => [(i % 33) + 1, 2, 3, 4, 5, 6]);
    expect(await getRandomnessReport(getTestPool(), 'ssq')).toBeNull();
  });
});
