// 历史数据包（seed data）的发现与导入。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  findSeedDataFiles,
  importSeedData,
  seedDataDirs,
  SEED_DATA_DIR_ENV,
  type SeedDataFile,
} from '../../src/lib/backup/seed-data';
import { buildBackupZip } from '../../src/lib/backup/build';

let tmp: string;

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'seed-data-'));
  await truncateAllTables(getTestPool());
  await getTestPool().query(
    "INSERT IGNORE INTO games (code, name, source) VALUES ('ssq', '双色球', 'zhcw,cwl')",
  );
});

describe('历史数据包的发现', () => {
  it('目录不存在不算错误（服务器没放数据包是正常情况）', () => {
    expect(findSeedDataFiles([join(tmp, 'not-exist')])).toEqual([]);
  });

  it('只认 lottery-backup*.zip / .json，其它文件忽略', () => {
    const dir = join(tmp, 'seed');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'lottery-backup-2026-12-11-2244.zip'), 'x');
    writeFileSync(join(dir, 'lottery-backup-2026-12-11-2244.json'), 'x');
    writeFileSync(join(dir, 'random.zip'), 'x');
    writeFileSync(join(dir, 'notes.txt'), 'x');

    const files = findSeedDataFiles([dir]);
    expect(files).toHaveLength(2);
    expect(files.map((f) => f.name).sort()).toEqual([
      'lottery-backup-2026-12-11-2244.json',
      'lottery-backup-2026-12-11-2244.zip',
    ]);
  });

  it('多个目录都找，新的排前面', () => {
    const a = join(tmp, 'a');
    const b = join(tmp, 'b');
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    writeFileSync(join(a, 'lottery-backup-old.zip'), 'x');
    writeFileSync(join(b, 'lottery-backup-new.zip'), 'x');
    // 修改 mtime，确保排序稳定
    const old = new Date(Date.now() - 60_000);
    require('node:fs').utimesSync(join(a, 'lottery-backup-old.zip'), old, old);

    const files = findSeedDataFiles([a, b]);
    expect(files.map((f) => f.name)).toEqual(['lottery-backup-new.zip', 'lottery-backup-old.zip']);
  });

  it('候选目录含环境变量指定的那个，且排在最前', () => {
    const saved = process.env[SEED_DATA_DIR_ENV];
    process.env[SEED_DATA_DIR_ENV] = '/tmp/explicit-seed';
    try {
      const dirs = seedDataDirs('/app');
      expect(dirs[0]).toBe('/tmp/explicit-seed');
      expect(dirs).toContain('/var/lib/lottery/seed');
      expect(dirs).toContain(join('/app', 'seed-data'));
    } finally {
      if (saved === undefined) delete process.env[SEED_DATA_DIR_ENV];
      else process.env[SEED_DATA_DIR_ENV] = saved;
    }
  });
});

describe('历史数据包的导入', () => {
  it('导入开奖记录与奖级，只补缺失期号', async () => {
    const pool = getTestPool();
    // 先放两期
    await pool.query(
      `INSERT INTO draws (game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES ('ssq', '2026001', '2026-01-01', '["01","02","03","04","05","06"]', '["07"]', NOW()),
              ('ssq', '2026002', '2026-01-02', '["02","03","04","05","06","07"]', '["08"]', NOW())`,
    );
    // 导出（包里含这两期）
    const zip = await buildBackupZip(pool);
    const file: SeedDataFile = {
      path: join(tmp, 'lottery-backup-test.zip'),
      name: 'lottery-backup-test.zip',
      size: zip.length,
      mtimeMs: Date.now(),
    };
    writeFileSync(file.path, zip);

    // 删掉一期 → 导入时应该只补这一期，另一期跳过
    await pool.query(`DELETE FROM draws WHERE game_code = 'ssq' AND issue = '2026002'`);

    const results = await importSeedData(pool, [file]);
    expect(results).toHaveLength(1);
    expect(results[0]!.ok).toBe(true);
    expect(results[0]!.importedDraws).toBe(1);      // 补回删掉的那期
    expect(results[0]!.skippedExisting).toBe(1);     // 还在的那期被跳过
    const [rows] = await pool.query(
      `SELECT issue FROM draws WHERE game_code = 'ssq' ORDER BY issue`,
    );
    expect(rows).toHaveLength(2);
  });

  it('包坏了 → 如实报告失败，不抛出（种子已经落库，不该连累初始化）', async () => {
    const pool = getTestPool();
    const file: SeedDataFile = {
      path: join(tmp, 'lottery-backup-broken.zip'),
      name: 'lottery-backup-broken.zip',
      size: 10,
      mtimeMs: Date.now(),
    };
    writeFileSync(file.path, 'not-a-zip');

    const results = await importSeedData(pool, [file]);
    expect(results).toHaveLength(1);
    expect(results[0]!.ok).toBe(false);
    expect(results[0]!.error).toBeTruthy();
    expect(results[0]!.importedDraws).toBe(0);
  });
});
