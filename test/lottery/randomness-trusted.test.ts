// 随机性体检的**可信历史区间**行为。
//
// 背景：大乐透 2014-01-01 之前的公开历史数据已知有系统性号码偏差
// （上游把旧「前区 6 + 后区 1」玩法期的结果改写成 5+2 形状时丢了信息）。
// 平台必须能把「整体偏离」拆成「旧历史段偏离、可信段正常」，
// 否则会把数据口径问题说成开奖机制问题。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { getRandomnessReport } from '../../src/lib/lottery/randomness';
import { getTrustedHistoryFrom } from '../../src/lib/lottery/catalog';

/** 批量插入开奖；pickMain 返回该期的主号码（5 个，1–35）。 */
async function insertDraws(
  gameCode: string,
  issuePrefix: string,
  count: number,
  dateOf: (index: number) => string,
  pickMain: (index: number) => number[],
): Promise<void> {
  const pool = getTestPool();
  const values: string[] = [];
  const params: unknown[] = [];
  for (let i = 0; i < count; i++) {
    const special = [((i * 7) % 12) + 1, ((i * 5 + 3) % 12) + 1];
    values.push('(?, ?, ?, ?, ?, NOW())');
    params.push(
      gameCode,
      `${issuePrefix}${String(i).padStart(3, '0')}`,
      dateOf(i),
      JSON.stringify(pickMain(i)),
      JSON.stringify(special),
    );
  }
  await pool.query(
    `INSERT INTO draws (game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
     VALUES ${values.join(', ')}`,
    params,
  );
}

/** 均匀取号：把 35 个号轮着取满，每期 5 个 —— 频次几乎完全均匀。 */
function uniformMain(index: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < 5; k += 1) out.push(((index * 5 + k) % 35) + 1);
  return out.sort((a, b) => a - b);
}

/** 偏号：只从 29–35 里取 —— 与均匀分布显著不符。 */
function biasedMain(index: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < 5; k += 1) out.push(29 + ((index * 5 + k) % 7));
  return [...new Set(out)].sort((a, b) => a - b);
}

beforeEach(async () => {
  const pool = getTestPool();
  await truncateAllTables(pool);
  await pool.query(
    "INSERT IGNORE INTO games (code, name, source) VALUES ('dlt', '超级大乐透', 'test')",
  );
});

describe('可信历史区间', () => {
  it('目录里标出了大乐透的可信历史起点', () => {
    expect(getTrustedHistoryFrom('dlt')).toBe('2014-01-01');
    expect(getTrustedHistoryFrom('ssq')).toBeNull();
  });

  it('偏离只出现在旧历史时：报 legacyOnly，可信段判为一致', async () => {
    // 2012 年（旧历史）：200 期全部偏在大号区
    await insertDraws('dlt', '120', 200, (i) => `2012-06-${String((i % 28) + 1).padStart(2, '0')}`, biasedMain);
    // 2015 年（可信历史）：200 期均匀
    await insertDraws('dlt', '150', 200, (i) => `2015-06-${String((i % 28) + 1).padStart(2, '0')}`, uniformMain);

    const report = await getRandomnessReport(getTestPool(), 'dlt');
    expect(report).not.toBeNull();
    expect(report!.totalDraws).toBe(400);
    expect(report!.trustedFrom).toBe('2014-01-01');

    // 整体（含旧历史）偏离
    expect(report!.main.verdict).toBe('deviates');

    // 可信段存在且一致
    expect(report!.trusted).not.toBeNull();
    expect(report!.trusted!.from).toBe('2014-01-01');
    expect(report!.trusted!.draws).toBe(200);
    expect(report!.trusted!.main.verdict).toBe('consistent');

    // 归因：旧历史的数据口径问题，不是开奖机制问题
    expect(report!.legacyOnly).toBe(true);
  });

  it('分年明细能定位偏离出现在哪一段', async () => {
    await insertDraws('dlt', '120', 200, (i) => `2012-06-${String((i % 28) + 1).padStart(2, '0')}`, biasedMain);
    await insertDraws('dlt', '150', 200, (i) => `2015-06-${String((i % 28) + 1).padStart(2, '0')}`, uniformMain);

    const report = await getRandomnessReport(getTestPool(), 'dlt');
    expect(report!.years.map((y) => y.label)).toEqual(['2012', '2015']);
    expect(report!.years[0]!.main.verdict).toBe('deviates');
    expect(report!.years[1]!.main.verdict).toBe('consistent');
  });

  it('偏离也出现在可信历史里时，不能归因到旧数据（legacyOnly = false）', async () => {
    // 2015 年（落在可信区间内）的 200 期全部偏在大号区
    await insertDraws('dlt', '150', 200, (i) => `2015-06-${String((i % 28) + 1).padStart(2, '0')}`, biasedMain);

    const report = await getRandomnessReport(getTestPool(), 'dlt');
    expect(report!.main.verdict).toBe('deviates');
    expect(report!.trusted).not.toBeNull();
    expect(report!.trusted!.draws).toBe(200);
    // 可信段自己就偏离 → 不能说成「只是旧数据的问题」
    expect(report!.trusted!.main.verdict).toBe('deviates');
    expect(report!.legacyOnly).toBe(false);
  });
});
