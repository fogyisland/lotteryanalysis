// test/frequency.test.ts
import './_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getTestPool } from './setup.js';
import { truncateAllTables } from './_lib/truncate.js';
import { upsertGame, upsertDraws } from '../src/lib/db/upsert.js';
import {
  mainNumberFrequency, specialNumberFrequency, numberFrequencies,
} from '../src/lib/analysis/frequency.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

function draw(issue: string, date: string, mains: string[], special: string[] = ['05']): NormalizedDraw {
  return {
    gameCode: 'ssq',
    issue,
    drawDate: date,
    numbersMain: mains,
    numbersSpecial: special,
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
    await upsertDraws([
      draw('2024001', '2024-01-01', ['01', '02', '03', '04', '05', '06']),
      draw('2024002', '2024-01-03', ['01', '07', '08', '09', '10', '11']),
    ]);
    const f = await mainNumberFrequency(pool, 'ssq', 1, 33);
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
    await upsertDraws([
      draw('2024001', '2024-01-01', ['99', '01', '02', '03', '04', '05']),
    ]);
    const f = await mainNumberFrequency(pool, 'ssq', 1, 33);
    expect(f.find((x) => x.number === '99')).toBeUndefined();
    expect(f[0]!.count).toBe(1);
  });

  it('号码按数字升序输出', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws([draw('2024001', '2024-01-01', ['05', '01', '03'])]);
    const f = await mainNumberFrequency(pool, 'ssq', 1, 33);
    const numbers = f.map((x) => x.number);
    expect(numbers).toEqual([...numbers].sort((a, b) => Number(a) - Number(b)));
  });

  it('数字型彩种的 0 号被统计（3D 主区 0–9）', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: '3d', name: '福彩3D', source: 'cwl' });
    await upsertDraws([
      {
        gameCode: '3d',
        issue: '2024002',
        drawDate: '2024-01-02',
        numbersMain: ['0', '1', '2'],
        numbersSpecial: [],
        salesAmount: 0,
        poolAmount: 0,
        prizeTiers: [],
        winnerRegions: [],
        sourceRef: null,
      },
    ]);
    const f = await mainNumberFrequency(pool, '3d', 0, 9);
    expect(f).toHaveLength(10);
    expect(f[0]).toEqual({ number: '00', count: 1, last_seen: '2024-01-02' });
    // 10 号不存在，不会被统计出来
    expect(f.some((x) => x.number === '10')).toBe(false);
  });
});

describe('specialNumberFrequency', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  it('只统计特别号码，范围 1..16 且随补零写法归一', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws([
      draw('2024001', '2024-01-01', ['01', '02', '03', '04', '05', '06'], ['05']),
      draw('2024002', '2024-01-03', ['01', '02', '03', '04', '05', '06'], ['16']),
      draw('2024003', '2024-01-05', ['07', '08', '09', '10', '11', '12'], ['5']),
    ]);
    const f = await specialNumberFrequency(pool, 'ssq', 1, 16);
    expect(f).toHaveLength(16);
    expect(f[4]).toEqual({ number: '05', count: 2, last_seen: '2024-01-05' });
    expect(f[15]).toEqual({ number: '16', count: 1, last_seen: '2024-01-03' });
    expect(f[0]).toEqual({ number: '01', count: 0, last_seen: null });
  });

  it('支持 0 开头的特别号范围（七星彩末位 0-14）', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'qxc', name: '七星彩', source: 'sporttery' });
    await upsertDraws([
      {
        gameCode: 'qxc',
        issue: '26141',
        drawDate: '2026-12-08',
        numbersMain: ['2', '0', '2', '2', '9', '8'],
        numbersSpecial: ['0'],
        salesAmount: 0,
        poolAmount: 0,
        prizeTiers: [],
        winnerRegions: [],
        sourceRef: null,
      },
      {
        gameCode: 'qxc',
        issue: '26140',
        drawDate: '2026-12-06',
        numbersMain: ['3', '0', '6', '2', '0', '1'],
        numbersSpecial: ['14'],
        salesAmount: 0,
        poolAmount: 0,
        prizeTiers: [],
        winnerRegions: [],
        sourceRef: null,
      },
    ]);
    const f = await specialNumberFrequency(pool, 'qxc', 0, 14);
    expect(f).toHaveLength(15);
    expect(f[0]).toEqual({ number: '00', count: 1, last_seen: '2026-12-08' });
    expect(f[14]).toEqual({ number: '14', count: 1, last_seen: '2026-12-06' });
  });

  it('特别号码缺失的期数不贡献计数', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws([
      draw('2024001', '2024-01-01', ['01', '02', '03', '04', '05', '06'], []),
      draw('2024002', '2024-01-03', ['01', '02', '03', '04', '05', '06'], ['09']),
    ]);
    const f = await specialNumberFrequency(pool, 'ssq', 1, 16);
    const total = f.reduce((s, row) => s + row.count, 0);
    expect(total).toBe(1);
    expect(f[8]!.count).toBe(1);
  });
});

describe('numberFrequencies（一次查询取两列）', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  it('主号与特别号一次返回，口径与单独统计完全一致', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws([
      draw('2024001', '2024-01-01', ['01', '02', '03', '04', '05', '06'], ['05']),
      draw('2024002', '2024-01-03', ['01', '07', '08', '09', '10', '11'], ['16']),
    ]);

    const pair = await numberFrequencies(pool, 'ssq', { min: 1, max: 33 }, { min: 1, max: 16 });
    expect(pair.main).toEqual(await mainNumberFrequency(pool, 'ssq', 1, 33));
    expect(pair.special).toEqual(await specialNumberFrequency(pool, 'ssq', 1, 16));
    expect(pair.main[0]).toEqual({ number: '01', count: 2, last_seen: '2024-01-03' });
    expect(pair.special![4]).toEqual({ number: '05', count: 1, last_seen: '2024-01-01' });
  });

  it('没有特别号的彩种只查主号列，special 为 null', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: '3d', name: '福彩3D', source: 'cwl' });
    await upsertDraws([
      {
        gameCode: '3d',
        issue: '2024002',
        drawDate: '2024-01-02',
        numbersMain: ['0', '1', '2'],
        numbersSpecial: [],
        salesAmount: 0,
        poolAmount: 0,
        prizeTiers: [],
        winnerRegions: [],
        sourceRef: null,
      },
    ]);

    const pair = await numberFrequencies(pool, '3d', { min: 0, max: 9 }, null);
    expect(pair.special).toBeNull();
    expect(pair.main).toHaveLength(10);
    expect(pair.main[0]).toEqual({ number: '00', count: 1, last_seen: '2024-01-02' });
  });

  it('号码列是脏 JSON 的那一期被跳过（记日志），其余照常统计', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws([draw('2024001', '2024-01-01', ['01', '02'], ['05'])]);
    // 比上一期更新的脏数据：直接写库，绕过 upsertDraws 的 JSON.stringify
    await pool.query(
      `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES ('ssq', '2024002', '2024-01-02', '不是 JSON', '["05"]', '2024-01-02T00:00:00Z')`,
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const pair = await numberFrequencies(pool, 'ssq', { min: 1, max: 33 }, { min: 1, max: 16 });

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
    // 只跳过坏掉的那一列：主号列坏 → 主号不计入（last_seen 仍是上一期）；
    // 特别号列是好的 → 照常计入。
    expect(pair.main[0]).toEqual({ number: '01', count: 1, last_seen: '2024-01-01' });
    expect(pair.special![4]).toEqual({ number: '05', count: 2, last_seen: '2024-01-02' });
  });
});