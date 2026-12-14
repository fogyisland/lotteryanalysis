import '../_lib/mock-client.js';
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { auditActionLabel, countAudit, listAudit, writeAudit } from '../../src/lib/audit';
import {
  deleteOldLoginAttempts, listLoginAttempts, recordLoginAttempt,
} from '../../src/lib/auth/login-attempts';
import { queryJobStatusCounts, queryJobs } from '../../src/lib/jobs/db';
import { listLogFiles, readLogFile } from '../../src/lib/jobs/log-files';
import {
  countAdminDraws, queryAdminDraws, queryAdminDrawsForExport,
} from '../../app/lib/admin-data';
import {
  DEFAULTS, getBackupConfig, getCollectConfig, getLastBackupDate, getRetentionConfig,
  getProxyConfig, writeSetting,
} from '../../src/lib/settings';
import { bumpSessionEpoch, getSessionEpoch, resetUserPassword } from '../../src/lib/auth/users';
import * as session from '../../src/lib/auth/session';
import * as users from '../../src/lib/auth/users';
import { requireAdminAction } from '../../src/lib/auth/admin-action';
import {
  BACKUP_DIR, listBackupArchives, readBackupArchive, runScheduledBackup,
} from '../../src/lib/backup/scheduled';

const RAW_ROOT = join(process.cwd(), 'data', 'raw');
const createdDirs: string[] = [];
const createdArchives: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const name of createdArchives.splice(0)) {
    try {
      unlinkSync(join(BACKUP_DIR, name));
    } catch {
      // 已被前一步删除
    }
  }
});

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

async function insertJob(overrides: {
  jobUuid: string;
  gameCode: string;
  status: string;
  startedAt: string;
  finishedAt?: string | null;
}): Promise<void> {
  const pool = getTestPool();
  await pool.query(
    `INSERT INTO jobs
       (job_uuid, game_code, scope, batch_id, status, trigger_user_id,
        started_at, finished_at, pid, log_path, exit_code, error, options)
     VALUES (?, ?, 'single', 'batch-1', ?, NULL, ?, ?, NULL, 'data/raw/x/.log/j.log', NULL, NULL, '{}')`,
    [
      overrides.jobUuid,
      overrides.gameCode,
      overrides.status,
      overrides.startedAt,
      overrides.finishedAt ?? null,
    ],
  );
}

describe('审计日志', () => {
  it('写入后可按动作与操作人筛选，计数一致', async () => {
    const pool = getTestPool();
    await writeAudit(pool, {
      actorId: 1, actorEmail: 'admin@x.com', action: 'user.create',
      targetType: 'user', targetId: '2', detail: '新建 member', ip: '10.0.0.1',
    });
    await writeAudit(pool, {
      actorId: 1, actorEmail: 'admin@x.com', action: 'draw.delete',
      targetType: 'draw', targetId: 'ssq/2024001', detail: null, ip: null,
    });
    await writeAudit(pool, {
      actorId: 2, actorEmail: 'ops@x.com', action: 'user.create',
      targetType: 'user', targetId: '3', detail: null, ip: null,
    });

    const all = await listAudit(pool, {});
    expect(all).toHaveLength(3);
    expect(all[0]!.action).toBe('user.create');
    expect(await countAudit(pool, { action: 'user.create' })).toBe(2);
    expect(await countAudit(pool, { actorEmail: 'ops' })).toBe(1);

    const filtered = await listAudit(pool, { action: 'user.create', actorEmail: 'admin' });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.target_id).toBe('2');
  });

  it('动作标签有中文映射，未知动作回退原值', () => {
    expect(auditActionLabel('user.force_logout')).toBe('强制下线');
    expect(auditActionLabel('custom.unknown')).toBe('custom.unknown');
  });
});

describe('登录记录', () => {
  it('记录成功与失败尝试，并可按邮箱筛选', async () => {
    const pool = getTestPool();
    await recordLoginAttempt(pool, { email: 'a@x.com', ip: '1.1.1.1', ok: true });
    await recordLoginAttempt(pool, { email: 'a@x.com', ip: '1.1.1.1', ok: false, reason: 'bad_credentials' });
    await recordLoginAttempt(pool, { email: 'b@x.com', ip: '2.2.2.2', ok: true });

    const rows = await listLoginAttempts(pool, 10);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.email).toBe('b@x.com');
    const onlyA = await listLoginAttempts(pool, 10, 'a@x.com');
    expect(onlyA).toHaveLength(2);
    expect(onlyA[0]!.ok).toBe(0);
    expect(onlyA[0]!.reason).toBe('bad_credentials');
  });

  it('按保留天数清理旧记录，保留近期记录', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO login_attempts (email, ip, ok, reason, created_at)
       VALUES ('old@x.com', '1.1.1.1', 1, NULL, DATE_SUB(NOW(), INTERVAL 10 DAY))`,
    );
    await recordLoginAttempt(pool, { email: 'new@x.com', ip: '1.1.1.1', ok: true });

    const deleted = await deleteOldLoginAttempts(pool, 5);
    expect(deleted).toBe(1);
    const left = await listLoginAttempts(pool, 10);
    expect(left).toHaveLength(1);
    expect(left[0]!.email).toBe('new@x.com');
  });
});

describe('任务查询', () => {
  it('按彩种/状态/日期筛选并分页，total 为筛选后总数', async () => {
    await insertJob({ jobUuid: 'j-failed', gameCode: 'ssq', status: 'failed', startedAt: '2024-01-01 08:00:00' });
    await insertJob({ jobUuid: 'j-done', gameCode: 'ssq', status: 'done', startedAt: '2024-01-02 08:00:00', finishedAt: '2024-01-02 08:05:00' });
    await insertJob({ jobUuid: 'j-kl8', gameCode: 'kl8', status: 'running', startedAt: '2024-02-01 08:00:00' });

    const pool = getTestPool();
    const failed = await queryJobs(pool, { statuses: ['failed'] });
    expect(failed.total).toBe(1);
    expect(failed.jobs[0]!.jobUuid).toBe('j-failed');

    const ssq = await queryJobs(pool, { gameCode: 'ssq' });
    expect(ssq.total).toBe(2);

    const day = await queryJobs(pool, { from: '2024-01-02', to: '2024-01-02' });
    expect(day.total).toBe(1);
    expect(day.jobs[0]!.status).toBe('done');

    const page2 = await queryJobs(pool, { limit: 1, offset: 1 });
    expect(page2.total).toBe(3);
    expect(page2.jobs).toHaveLength(1);
  });

  it('状态计数按彩种过滤但不应用状态条件', async () => {
    await insertJob({ jobUuid: 'j-1', gameCode: 'ssq', status: 'failed', startedAt: '2024-01-01 08:00:00' });
    await insertJob({ jobUuid: 'j-2', gameCode: 'ssq', status: 'done', startedAt: '2024-01-02 08:00:00', finishedAt: '2024-01-02 08:05:00' });
    await insertJob({ jobUuid: 'j-3', gameCode: 'kl8', status: 'running', startedAt: '2024-02-01 08:00:00' });

    const pool = getTestPool();
    const counts = await queryJobStatusCounts(pool, { gameCode: 'ssq' });
    expect(counts.find((row) => row.status === 'failed')?.count).toBe(1);
    expect(counts.find((row) => row.status === 'done')?.count).toBe(1);
    expect(counts.find((row) => row.status === 'running')).toBeUndefined();
  });
});

describe('开奖数据查询与导出', () => {
  it('日期区间与期号模糊筛选生效，导出读取全部匹配行', async () => {
    const pool = getTestPool();
    await pool.query(`INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl')`);
    await pool.query(`INSERT INTO games(code, name, source) VALUES('kl8','快乐8','cwl')`);
    await pool.query(
      `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, sales_amount, pool_amount, fetched_at)
       VALUES
       ('ssq','2024001','2024-01-01','["01","02"]','["03"]',1000,2000,'2024-01-02T00:00:00Z'),
       ('ssq','2024002','2024-02-01','["04","05"]','["06"]',NULL,NULL,'2024-02-02T00:00:00Z'),
       ('kl8','2024001','2024-01-15','["07"]','[]',3000,4000,'2024-01-16T00:00:00Z')`,
    );

    const jan = await queryAdminDraws(pool, { from: '2024-01-01', to: '2024-01-31' });
    expect(jan).toHaveLength(2);
    expect(await countAdminDraws(pool, { from: '2024-01-01', to: '2024-01-31' })).toBe(2);

    const byIssue = await queryAdminDraws(pool, { keyword: '2024002' });
    expect(byIssue).toHaveLength(1);
    expect(byIssue[0]!.game_code).toBe('ssq');

    const exported = await queryAdminDrawsForExport(pool, { gameCode: 'ssq' });
    expect(exported).toHaveLength(2);
    expect(exported.map((row) => row.issue).sort()).toEqual(['2024001', '2024002']);
  });

  it('limit 上限 200 且 offset 生效', async () => {
    const pool = getTestPool();
    await pool.query(`INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl')`);
    for (let i = 1; i <= 5; i += 1) {
      const issue = `2024${String(i).padStart(3, '0')}`;
      await pool.query(
        `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
         VALUES('ssq', ?, '2024-01-01', '[]', '[]', '2024-01-01T00:00:00Z')`,
        [issue],
      );
    }
    const clamped = await queryAdminDraws(pool, { limit: 1000 });
    expect(clamped.length).toBeLessThanOrEqual(200);
    expect(clamped).toHaveLength(5);

    const offset = await queryAdminDraws(pool, { limit: 2, offset: 2 });
    expect(offset).toHaveLength(2);
  });
});

describe('日志文件浏览', () => {
  it('拒绝路径穿越，安全文件可读并出现在列表中', () => {
    const game = `zztest${Math.floor(Math.random() * 1_000_000)}`;
    const dir = join(RAW_ROOT, game, '.log');
    createdDirs.push(join(RAW_ROOT, game));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'sample.log'), 'line-1\nline-2\n', 'utf8');

    expect(readLogFile('../etc', 'passwd.log')).toBeNull();
    expect(readLogFile(game, '../sample.log')).toBeNull();
    expect(readLogFile(game, 'sample.log')).toBe('line-1\nline-2\n');

    const listed = listLogFiles();
    expect(listed.some((file) => file.gameCode === game && file.name === 'sample.log')).toBe(true);
  });
});

describe('设置项新键', () => {
  it('采集范围可读写，非法值回退默认', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'collect', { recentDraws: 12 });
    expect(await getCollectConfig(pool)).toEqual({ recentDraws: 12 });

    await writeSetting(pool, 'collect', { recentDraws: 0 });
    expect(await getCollectConfig(pool)).toEqual(DEFAULTS.collect);
  });

  it('代理配置可读写；地址不对只降级为直连，勾选范围要保住', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'proxy', {
      url: 'http://user:pass@1.2.3.4:8080',
      scopes: ['collect', 'wecom'],
    });
    expect(await getProxyConfig(pool)).toEqual({
      url: 'http://user:pass@1.2.3.4:8080',
      scopes: ['collect', 'wecom'],
    });

    // 没写过 → 默认值（直连 + 只勾采集）
    await writeSetting(pool, 'proxy', {});
    expect(await getProxyConfig(pool)).toEqual(DEFAULTS.proxy);

    // 地址格式不对 → 只降级为直连，**范围不能被清掉**
    await writeSetting(pool, 'proxy', { url: 'socks5://1.2.3.4:1080', scopes: ['wecom'] });
    expect(await getProxyConfig(pool)).toEqual({ url: null, scopes: ['wecom'] });

    // 非法范围被剔除
    await writeSetting(pool, 'proxy', { url: null, scopes: ['collect', '不存在的'] });
    expect(await getProxyConfig(pool)).toEqual({ url: null, scopes: ['collect'] });
  });

  it('保留策略与备份计划非法值回退默认', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'retention', { loginAttemptDays: 7, logDays: 14, jobDays: 30 });
    expect(await getRetentionConfig(pool)).toEqual({ loginAttemptDays: 7, logDays: 14, jobDays: 30 });

    await writeSetting(pool, 'retention', { loginAttemptDays: -1, logDays: 14, jobDays: 30 });
    expect(await getRetentionConfig(pool)).toEqual(DEFAULTS.retention);

    await writeSetting(pool, 'backup', { enabled: true, fireAt: '03:30', keep: 5 });
    expect(await getBackupConfig(pool)).toEqual({ enabled: true, fireAt: '03:30', keep: 5 });

    await writeSetting(pool, 'backup', { enabled: true, fireAt: '99:99', keep: 5 });
    expect(await getBackupConfig(pool)).toEqual(DEFAULTS.backup);
  });

  it('最近备份日期非法时回退 null', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'last_backup_date', 'not-a-date');
    expect(await getLastBackupDate(pool)).toBeNull();
  });
});

describe('会话版本号（强制下线）', () => {
  async function seedAdmin(): Promise<number> {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO users (email, password_hash, role) VALUES ('admin@x.com', 'hash', 'admin')`,
    );
    const [rows] = await pool.query(`SELECT id FROM users WHERE email = 'admin@x.com'`);
    return Number((rows as Array<{ id: number }>)[0]!.id);
  }

  it('版本号递增后旧 epoch 失效，匹配时放行', async () => {
    const userId = await seedAdmin();
    const pool = getTestPool();
    expect(await getSessionEpoch(pool, userId)).toBe(0);

    vi.spyOn(session, 'getSession').mockResolvedValue({
      userId, email: 'admin@x.com', role: 'admin', createdAt: 1, epoch: 0,
    });
    expect(await requireAdminAction()).toMatchObject({ ok: true });

    expect(await bumpSessionEpoch(pool, userId)).toBe(1);
    expect(await requireAdminAction()).toEqual({ ok: false, error: 'no_session' });

    vi.spyOn(session, 'getSession').mockResolvedValue({
      userId, email: 'admin@x.com', role: 'admin', createdAt: 1, epoch: 1,
    });
    expect(await requireAdminAction()).toMatchObject({ ok: true });
  });

  it('数据库校验异常时 fail-closed，拒绝写操作', async () => {
    const userId = await seedAdmin();
    vi.spyOn(session, 'getSession').mockResolvedValue({
      userId, email: 'admin@x.com', role: 'admin', createdAt: 1, epoch: 0,
    });
    vi.spyOn(users, 'getSessionEpoch').mockRejectedValue(new Error('db down'));

    // 校验做不了 = 不能证明会话未被强制下线 → 拒绝。
    // （早先是 fail-open：数据库抖动期间「强制下线」会被静默绕过。）
    const guard = await requireAdminAction();
    expect(guard).toEqual({ ok: false, error: 'no_session' });
  });

  it('重置密码同时递增版本号', async () => {
    const userId = await seedAdmin();
    const pool = getTestPool();
    await resetUserPassword(pool, userId, 'NewPassword123');
    expect(await getSessionEpoch(pool, userId)).toBe(1);
  });
});

describe('定时备份', () => {
  it('未启用或未到点不触发', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'backup', { enabled: false, fireAt: '03:30', keep: 7 });
    expect(await runScheduledBackup(pool, new Date(2024, 0, 1, 12, 0, 0))).toBe(false);

    await writeSetting(pool, 'backup', { enabled: true, fireAt: '23:00', keep: 7 });
    expect(await runScheduledBackup(pool, new Date(2024, 0, 1, 12, 0, 0))).toBe(false);
  });

  it('到点且当天未备份时生成归档，可读且名称合法', async () => {
    const pool = getTestPool();
    await pool.query(`INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl')`);
    await writeSetting(pool, 'backup', { enabled: true, fireAt: '03:30', keep: 7 });

    const candidate = 'lottery-backup-2024-01-01-1200.zip';
    try {
      unlinkSync(join(BACKUP_DIR, candidate));
    } catch {
      // 文件不存在是正常情况
    }
    const before = new Set(listBackupArchives().map((archive) => archive.name));
    const now = new Date(2024, 0, 1, 12, 0, 0);
    expect(await runScheduledBackup(pool, now)).toBe(true);

    const after = listBackupArchives();
    const created = after.filter((archive) => !before.has(archive.name));
    createdArchives.push(...created.map((archive) => archive.name));

    expect(created).toHaveLength(1);
    const name = created[0]!.name;
    expect(name).toMatch(/^lottery-backup-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/);
    const content = readBackupArchive(name);
    expect(content).not.toBeNull();
    expect((content as Buffer).length).toBeGreaterThan(0);

    expect(readBackupArchive('../' + name)).toBeNull();
    expect(readBackupArchive('lottery-backup-2024-01-01.zip')).toBeNull();

    const lastDate = await getLastBackupDate(pool);
    expect(lastDate).toBe('2024-01-01');
  });
});

describe('总览页 SSR', () => {
  it('渲染指标与最近任务区块', async () => {
    const pool = getTestPool();
    await pool.query(`INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl')`);
    await pool.query(
      `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES('ssq','2024001','2024-01-01','[]','[]','2024-01-01T00:00:00Z')`,
    );
    await insertJob({ jobUuid: 'overview-job', gameCode: 'ssq', status: 'done', startedAt: '2024-01-02 08:00:00', finishedAt: '2024-01-02 08:01:00' });

    const { default: OverviewPage } = await import('../../app/admin/(authed)/overview/page');
    const html = renderToString(await OverviewPage());
    expect(html).toContain('总览');
    expect(html).toContain('采集成功率');
    expect(html).toContain('最近任务');
    expect(html).toContain('overview');
  });
});
