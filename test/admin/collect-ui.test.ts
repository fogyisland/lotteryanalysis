// @testing-library/react 未安装（且无 jsdom 环境），按 brief Step 1 的 fallback
// 用 react-dom/server 的 renderToString 做结构断言。测试文件保持 .ts，
// 因此用 createElement 而非 JSX（tsconfig include 只覆盖 test/**/*.ts）。
import '../_lib/mock-client.js';
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { Job } from '../../src/lib/jobs/db';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { listRecentJobs } from '../../src/lib/jobs/db';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('../../app/admin/(authed)/actions', () => ({
  triggerCollectAction: vi.fn(),
  triggerCollectAllAction: vi.fn(),
  cancelJobAction: vi.fn(),
  rollbackJobAction: vi.fn(),
}));

const { CollectRowButton } = await import('../../app/admin/CollectRowButton');
const { CollectControls } = await import('../../app/admin/CollectControls');
const { RecentJobs } = await import('../../app/admin/RecentJobs');

const mockJob: Job = {
  id: 1, jobUuid: 'abc-123', gameCode: 'ssq', scope: 'single', batchId: 'b1',
  status: 'done', triggerUserId: 1, startedAt: '2026-08-12T10:00:00Z',
  finishedAt: '2026-08-12T10:00:12Z', pid: null, logPath: '/x',
  exitCode: 0, error: null, options: {},
};

/** renderToString 会插入 <!-- --> 文本分隔符，断言前先去掉。 */
function html(el: React.ReactElement): string {
  return renderToString(el).replace(/<!--[\s\S]*?-->/g, '');
}

describe('<CollectRowButton />', () => {
  it('显示「采集」文字', () => {
    const out = html(createElement(CollectRowButton, { gameCode: 'ssq' }));
    expect(out).toMatch(/<button[^>]*>采集<\/button>/);
  });

  it('带 btn-collect class 且默认可点击', () => {
    const out = html(createElement(CollectRowButton, { gameCode: 'ssq' }));
    expect(out).toContain('btn btn-collect');
    expect(out).not.toContain('disabled');
  });

  it('提供「全量」按钮用于拉取该彩种历史', () => {
    const out = html(createElement(CollectRowButton, { gameCode: 'ssq' }));
    expect(out).toMatch(/<button[^>]*>全量<\/button>/);
    expect(out).toContain('btn-history');
  });
});

describe('<CollectControls />', () => {
  it('显示「启动全部彩种采集」按钮', () => {
    const out = html(createElement(CollectControls));
    expect(out).toMatch(/启动全部彩种采集/);
  });

  it('显示「拉取全部历史」按钮', () => {
    const out = html(createElement(CollectControls));
    expect(out).toMatch(/拉取全部历史/);
    expect(out).toContain('btn-history');
  });
});

describe('<RecentJobs />', () => {
  it('空 jobs 数组显示「暂无任务」', () => {
    const out = html(createElement(RecentJobs, { jobs: [] }));
    expect(out).toMatch(/暂无任务/);
  });

  it('渲染 job 列表含 status badge', () => {
    const out = html(createElement(RecentJobs, { jobs: [mockJob] }));
    expect(out).toMatch(/abc-123/);
    expect(out).toMatch(/done/);
    expect(out).toContain('job-status done');
  });

  it('done job 不显示取消/回滚按钮', () => {
    const out = html(createElement(RecentJobs, { jobs: [mockJob] }));
    expect(out).not.toMatch(/回滚/);
    expect(out).not.toMatch(/取消/);
  });

  it('failed job 显示「回滚」按钮', () => {
    const failed: Job = { ...mockJob, status: 'failed' };
    const out = html(createElement(RecentJobs, { jobs: [failed] }));
    expect(out).toMatch(/<button[^>]*>回滚<\/button>/);
  });

  it('running job 显示「取消」按钮', () => {
    const running: Job = { ...mockJob, status: 'running', pid: 1, finishedAt: null };
    const out = html(createElement(RecentJobs, { jobs: [running] }));
    expect(out).toMatch(/<button[^>]*>取消<\/button>/);
  });

  it('渲染耗时列', () => {
    const out = html(createElement(RecentJobs, { jobs: [mockJob] }));
    expect(out).toMatch(/12\.0s/);
  });
});

describe('RecentJobs 日志链接', () => {
  it('每行日志链接指向 /admin/logs/{jobUuid}', async () => {
    const pool = getTestPool();
    await truncateAllTables(pool);
    // jobs.trigger_user_id 有 FK → users.id，需先插 user
    await pool.query(`INSERT INTO users (id, email, password_hash) VALUES (1, 'a@b', 'x')`);
    await pool.query(
      `INSERT INTO jobs (job_uuid, game_code, scope, batch_id, status, log_path, options)
       VALUES ('abc-1234', 'ssq', 'single', 'b1', 'done', 'data/raw/ssq/.log/x.log', '{}')`,
    );
    const jobs = await listRecentJobs(10);
    expect(jobs).toHaveLength(1);

    const out = html(createElement(RecentJobs, { jobs }));
    expect(out).toMatch(/href="\/admin\/logs\/abc-1234"/);
  }, 20_000);
});

describe('collectErrorMessage()', () => {
  // 直接覆盖 8 个 CollectError code；映射是类型穷举的 Record，
  // 所以一旦 action-types.ts 新增 code 而此处未补，typecheck 会失败。
  const cases: Array<[import('../../app/admin/(authed)/action-types').CollectError, string]> = [
    ['no_session', '会话已过期，请重新登录'],
    ['unknown_game', '未知彩种'],
    ['job_running', '已有任务正在运行'],
    ['spawn_failed', '启动采集进程失败'],
    ['not_found', '记录不存在'],
    ['not_running', '任务不在运行中'],
    ['unknown_job', '未知任务'],
    ['no_batch', '无对应批次数据'],
  ];

  for (const [code, expected] of cases) {
    it(`映射 ${code} → 中文文案`, async () => {
      const { collectErrorMessage } = await import('../../app/admin/(authed)/action-error-messages');
      expect(collectErrorMessage(code)).toBe(expected);
    });
  }
});