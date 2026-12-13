// test/db/schema-version.test.ts
//
// 数据库结构版本跟踪：程序期望的版本 vs 数据库已记录的版本。
//
// 为什么重要：结构自动更新是「缺什么补什么」的自愈机制 —— 它保证功能正确，
// 但不回答「我这套数据库是哪个版本、比程序旧还是新」。
// 版本账本让后台能一眼看出来。
import { describe, it, expect, beforeEach } from 'vitest';
// ensureSchema 走的是生产模块里的 pool —— 必须用 mock-client 把它指到测试 schema
import '../_lib/mock-client.js';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  APP_SCHEMA_VERSION, getSchemaStatus, recordSchemaVersion,
} from '../../src/lib/db/schema-version.js';
import { ensureSchema } from '../../src/lib/db/client.js';

const pool = getTestPool;

describe('数据库结构版本', () => {
  beforeEach(async () => {
    await truncateAllTables(pool());
  });

  it('ensureSchema 之后会记下当前程序期望的版本', async () => {
    await ensureSchema();
    const status = await getSchemaStatus(pool());
    expect(status.appVersion).toBe(APP_SCHEMA_VERSION);
    expect(status.dbVersion).toBe(APP_SCHEMA_VERSION);
    expect(status.state).toBe('up-to-date');
    expect(status.applied).toContain(APP_SCHEMA_VERSION);
  });

  it('重复执行不会记重复行（重启多少次都只有一行）', async () => {
    await recordSchemaVersion(pool());
    await recordSchemaVersion(pool());
    const [rows] = await pool().query(
      'SELECT COUNT(*) n FROM schema_migrations WHERE version = ?',
      [APP_SCHEMA_VERSION],
    );
    expect((rows as Array<{ n: number }>)[0]!.n).toBe(1);
  });

  it('老库（没有这张表）→ 读出来是「未记录」，不是报错', async () => {
    // 表被删掉 = 模拟还没建表的老库
    await pool().query('DROP TABLE IF EXISTS schema_migrations');
    const status = await getSchemaStatus(pool());
    expect(status.dbVersion).toBeNull();
    expect(status.state).toBe('unrecorded');
    expect(status.applied).toEqual([]);
  });

  it('数据库的版本比程序旧 → 明确报告「要重启应用补齐」', async () => {
    // 造一个更旧的版本记录
    await ensureSchema();
    await pool().query('DELETE FROM schema_migrations');
    await pool().query(
      "INSERT INTO schema_migrations (version, applied_at) VALUES ('2020-01-01', NOW())",
    );
    const status = await getSchemaStatus(pool());
    expect(status.dbVersion).toBe('2020-01-01');
    expect(status.state).toBe('behind');
    expect(status.appVersion).toBe(APP_SCHEMA_VERSION);
  });

  it('数据库比程序新（程序被回滚）→ 单独一种状态，不能显示「已是最新」', async () => {
    // 回滚是生产事故的常见动作 —— 早先只判 >= → 回滚后显示「已是最新 ✓」，
    // 把最该报警的情况伪装成正常。
    await ensureSchema();
    await pool().query('DELETE FROM schema_migrations');
    await pool().query(
      "INSERT INTO schema_migrations (version, applied_at) VALUES ('2999-01-01', NOW())",
    );
    const status = await getSchemaStatus(pool());
    expect(status.dbVersion).toBe('2999-01-01');
    expect(status.state).toBe('ahead');
  });
});
