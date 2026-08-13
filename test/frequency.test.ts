// test/frequency.test.ts
import './_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from './setup.js';
import { truncateAllTables } from './_lib/truncate.js';
import { upsertGame, upsertDraws } from '../src/lib/db/upsert.js';
import { mainNumberFrequency } from '../src/lib/analysis/frequency.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

function draw(issue: string, date: string, mains: string[]): NormalizedDraw {
  return {
    gameCode: 'ssq',
    issue,
    drawDate: date,
    numbersMain: mains,
    numbersSpecial: ['05'],
    salesAmount: 0,
    poolAmount: 0,
    prizeTiers: [],
    winnerRegions: [],
    sourceRef: null,
  };
}

describe('mainNumberFrequency', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  it('统计每号出现次数，last_seen 取最新一期', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws(pool, [
      draw('2024001', '2024-01-01', ['01', '02', '03', '04', '05', '06']),
      draw('2024002', '2024-01-03', ['01', '07', '08', '09', '10', '11']),
    ]);
    const f = await mainNumberFrequency(pool, 'ssq', 33);
    expect(f[0]).toEqual({ number: '01', count: 2, last_seen: '2024-01-03' });
    expect(f[1]).toEqual({ number: '02', count: 1, last_seen: '2024-01-01' });
    expect(f[5]).toEqual({ number: '06', count: 1, last_seen: '2024-01-01' });
    expect(f[6]).toEqual({ number: '07', count: 1, last_seen: '2024-01-03' });
    expect(f[10]).toEqual({ number: '11', count: 1, last_seen: '2024-01-03' });
    // 12..33 全部 0
    for (let i = 12; i <= 33; i++) {
      expect(f[i - 1]!.count).toBe(0);
      expect(f[i - 1]!.last_seen).toBeNull();
    }
  });

  it('超出 mainMax 的号码忽略', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws(pool, [
      draw('2024001', '2024-01-01', ['99', '01', '02', '03', '04', '05']),
    ]);
    const f = await mainNumberFrequency(pool, 'ssq', 33);
    expect(f.find((x) => x.number === '99')).toBeUndefined();
    expect(f[0]!.count).toBe(1);
  });

  it('号码按数字升序输出', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws(pool, [draw('2024001', '2024-01-01', ['05', '01', '03'])]);
    const f = await mainNumberFrequency(pool, 'ssq', 33);
    const numbers = f.map((x) => x.number);
    expect(numbers).toEqual([...numbers].sort((a, b) => Number(a) - Number(b)));
  });
});