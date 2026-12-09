import { beforeEach, describe, expect, it } from 'vitest';
import { getTestPool } from '../setup';
import { truncateAllTables } from '../_lib/truncate';
import { importBackup, extractBackup } from '../../src/lib/backup/import';
import { createZip } from '../../src/lib/backup/zip';
import { BACKUP_FORMAT, BACKUP_VERSION, type BackupFile } from '../../src/lib/backup/types';

function makeBackup(overrides: Partial<BackupFile> = {}): BackupFile {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: '2026-12-08T12:00:00.000Z',
    games: [{ code: 'ssq', name: '双色球', source: 'cwl', firstIssueDate: '2026-01-01' }],
    draws: [
      {
        gameCode: 'ssq',
        issue: '2026001',
        drawDate: '2026-01-01',
        numbersMain: ['01', '05', '09', '12', '20', '33'],
        numbersSpecial: ['07'],
        salesAmount: 12345600,
        poolAmount: 98765400,
        sourceRef: 'demo/1.json',
        fetchedAt: '2026-01-02T00:00:00.000Z',
      },
      {
        gameCode: 'ssq',
        issue: '2026002',
        drawDate: '2026-01-03',
        numbersMain: ['02', '06', '10', '13', '21', '31'],
        numbersSpecial: ['08'],
        salesAmount: null,
        poolAmount: null,
        sourceRef: null,
        fetchedAt: '2026-01-04T00:00:00.000Z',
      },
    ],
    prizeTiers: [
      {
        gameCode: 'ssq', issue: '2026001', tierKey: '1', tierLabel: '一等奖',
        tierOrder: 1, winnerCount: 3, prizePerBet: 5000000, totalPrize: 15000000,
      },
    ],
    winnerRegions: [
      { gameCode: 'ssq', issue: '2026001', region: '北京', betCount: 1 },
      { gameCode: 'ssq', issue: '2026001', region: '上海', betCount: 2 },
    ],
    ...overrides,
  };
}

async function count(table: string): Promise<number> {
  const [rows] = await getTestPool().query(`SELECT count(*) AS c FROM ${table}`);
  return Number((rows as Array<{ c: number }>)[0]?.c ?? 0);
}

describe('backup import', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  it('imports missing issues with prize tiers and regions', async () => {
    const summary = await importBackup(getTestPool(), makeBackup());
    expect(summary.importedDraws).toBe(2);
    expect(summary.skippedExisting).toBe(0);
    expect(summary.importedPrizeTiers).toBe(1);
    expect(summary.importedWinnerRegions).toBe(2);

    expect(await count('games')).toBe(1);
    expect(await count('draws')).toBe(2);
    expect(await count('prize_tiers')).toBe(1);
    expect(await count('winner_regions')).toBe(2);
  });

  it('skips issues that already exist on a second import', async () => {
    await importBackup(getTestPool(), makeBackup());
    const second = await importBackup(getTestPool(), makeBackup());
    expect(second.importedDraws).toBe(0);
    expect(second.skippedExisting).toBe(2);
    expect(second.importedPrizeTiers).toBe(0);
    expect(second.importedWinnerRegions).toBe(0);
    expect(await count('draws')).toBe(2);
  });

  it('重复导入不会把 games.source 拼成脏值', async () => {
    const pool = getTestPool();
    // 服务器上 games.source 已经是 'zhcw,cwl'（种子写入），
    // 备份里也是 'zhcw,cwl' —— 旧实现无条件 CONCAT，重复导入会变成
    // 'zhcw,cwl,zhcw,cwl'。
    await pool.query(
      `INSERT INTO games (code, name, source) VALUES ('ssq','双色球','zhcw,cwl')`,
    );
    await importBackup(pool, makeBackup({
      games: [{ code: 'ssq', name: '双色球', source: 'zhcw,cwl', firstIssueDate: '2026-01-01' }],
    }));

    const [rows] = await pool.query(`SELECT source FROM games WHERE code='ssq'`);
    expect((rows as Array<{ source: string }>)[0]!.source).toBe('zhcw,cwl');
  });

  it('来源不在列表里时才追加', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO games (code, name, source) VALUES ('ssq','双色球','zhcw')`,
    );
    await importBackup(pool, makeBackup({
      games: [{ code: 'ssq', name: '双色球', source: 'zhcw,cwl', firstIssueDate: '2026-01-01' }],
    }));

    const [rows] = await pool.query(`SELECT source FROM games WHERE code='ssq'`);
    // 'zhcw' 已在列表里 → 不重复追加；'cwl' 不在 → 追加
    expect((rows as Array<{ source: string }>)[0]!.source).toBe('zhcw,cwl');
  });

  it('deduplicates issues inside the same backup file (last wins)', async () => {
    const backup = makeBackup();
    backup.draws.push({ ...backup.draws[0]!, numbersMain: ['01', '02', '03', '04', '05', '06'] });
    const summary = await importBackup(getTestPool(), backup);
    expect(summary.skippedDuplicate).toBe(1);
    expect(summary.importedDraws).toBe(2);

    const [rows] = await getTestPool().query(
      "SELECT numbers_main FROM draws WHERE game_code='ssq' AND issue='2026001'",
    );
    expect(JSON.parse((rows as Array<{ numbers_main: string }>)[0]!.numbers_main)).toEqual([
      '01', '02', '03', '04', '05', '06',
    ]);
  });

  it('extracts a backup from a zip buffer', async () => {
    const backup = makeBackup();
    const zip = createZip([
      { name: 'README.txt', data: 'backup' },
      { name: 'lottery-backup.json', data: JSON.stringify(backup) },
    ]);
    const parsed = extractBackup(zip, 'lottery-backup.zip');
    expect(parsed.draws).toHaveLength(2);
    expect(parsed.format).toBe(BACKUP_FORMAT);

    const summary = await importBackup(getTestPool(), parsed);
    expect(summary.importedDraws).toBe(2);
  });

  it('accepts a plain JSON backup', async () => {
    const parsed = extractBackup(Buffer.from(JSON.stringify(makeBackup())), 'backup.json');
    expect(parsed.games[0]!.code).toBe('ssq');
  });

  it('rejects unrelated JSON', () => {
    expect(() => extractBackup(Buffer.from('{"foo":1}'), 'x.json')).toThrow(/格式|结构/);
  });
});
