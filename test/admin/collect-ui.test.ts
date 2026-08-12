// @testing-library/react 未安装（且无 jsdom 环境），按 brief Step 1 的 fallback
// 用 react-dom/server 的 renderToString 做结构断言。测试文件保持 .ts，
// 因此用 createElement 而非 JSX（tsconfig include 只覆盖 test/**/*.ts）。
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { Job } from '../../src/lib/jobs/db';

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
});

describe('<CollectControls />', () => {
  it('显示「全量重跑所有彩种」按钮', () => {
    const out = html(createElement(CollectControls));
    expect(out).toMatch(/全量重跑所有彩种/);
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
