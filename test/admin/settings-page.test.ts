import '../_lib/mock-client.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import * as session from '../../src/lib/auth/session';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

// settings/page.tsx 是 async server component（Task 8 后）。React 18 同步
// renderToString 不能直接 await Promise，会抛 "A component suspended"。
// mock 三个 settings 读取 + 两个 client 组件，让 page 退化成同步 renderToString
// 能渲染的 sync 版本。SettingsForm / RunNowButton / TestAlertButton 内部用
// useState/useTransition，必须替换成纯函数组件才能 SSR-render。
vi.mock('../../src/lib/settings', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/settings')>('../../src/lib/settings');
  return {
    ...actual,
    getScheduleTime: vi.fn(async () => ({ fireAt: '22:00' })),
    getAlertsConfig: vi.fn(async () => ({ enabled: false, webhookUrl: null })),
    getPollIntervals: vi.fn(async () => ({ logPollMs: 250, heartbeatMs: 15000 })),
    getNotifyConfig: vi.fn(async () => ({ channels: [] })),
    getSmtpConfig: vi.fn(async () => actual.DEFAULTS.smtp),
    getCollectConfig: vi.fn(async () => ({ recentDraws: 3, fetchProxy: null })),
    getRetentionConfig: vi.fn(async () => ({ loginAttemptDays: 30, logDays: 30, jobDays: 90 })),
    getBackupConfig: vi.fn(async () => ({ enabled: false, fireAt: '03:30', keep: 7 })),
    getLastBackupDate: vi.fn(async () => null),
  };
});

vi.mock('../../app/admin/(authed)/settings/SettingsForm', () => ({
  SettingsForm: ({ defaults }: { defaults: { fireAt: string; enabled: boolean; webhookUrl: string | null; logPollMs: number; heartbeatMs: number } }) =>
    createElement('form', { 'data-testid': 'settings-form' },
      createElement('input', { name: 'fireAt', defaultValue: defaults.fireAt }),
      createElement('input', { type: 'checkbox', name: 'enabled', defaultChecked: defaults.enabled }),
      createElement('input', { name: 'webhookUrl', defaultValue: defaults.webhookUrl ?? '' }),
      createElement('input', { name: 'logPollMs', defaultValue: String(defaults.logPollMs) }),
      createElement('input', { name: 'heartbeatMs', defaultValue: String(defaults.heartbeatMs) }),
    ),
}));

vi.mock('../../app/admin/(authed)/settings/RunNowButton', () => ({
  RunNowButton: () => createElement('button', { type: 'button' }, '立即运行'),
}));

vi.mock('../../app/admin/(authed)/settings/TestAlertButton', () => ({
  TestAlertButton: () => createElement('button', { type: 'button' }, '发送测试消息'),
}));

vi.mock('../../app/admin/(authed)/settings/WecomChannels', () => ({
  WecomChannels: ({ defaults }: { defaults: Array<{ id: string }> }) =>
    createElement('section', { 'data-testid': 'wecom-channels' }, `企业微信群通知(${defaults.length})`),
}));

// 采集范围/保留/备份面板是 async server page 里挂载的 client 组件，内部直接
// import server actions。SSR 测试里替换成静态占位，避免触发 next/cache 等
// 请求上下文依赖，同时保留“区块已渲染”的断言。
vi.mock('../../app/admin/(authed)/settings/AutomationPanels', () => ({
  AutomationPanels: () =>
    createElement('section', { 'data-testid': 'automation-panels' }, '采集范围 数据保留与清理 定时备份'),
}));

function html(el: React.ReactElement | Promise<React.ReactElement>): string {
  // settings/page.tsx 是 async server component（Task 8 后），返回值是
  // Promise<JSX.Element>。renderToString 不能 await — 但 `el` 此时是 Promise，
  // React 见到 thenable 当成异步节点抛 "suspended"。这里先 await el 再 render。
  return renderToString(el as React.ReactElement).replace(/<!--[\s\S]*?-->/g, '');
}

describe('/admin/settings SSR', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', role: 'admin' as const, createdAt: 1 });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('渲染含 fireAt / webhookUrl / logPollMs / heartbeatMs 四个字段及默认值', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(await Page());
    expect(out).toMatch(/name="fireAt"/);
    expect(out).toMatch(/value="22:00"/);
    expect(out).toMatch(/name="webhookUrl"/);
    expect(out).toMatch(/name="logPollMs"/);
    expect(out).toMatch(/value="250"/);
    expect(out).toMatch(/name="heartbeatMs"/);
    expect(out).toMatch(/value="15000"/);
  });

  it('含「立即运行」按钮与「发送测试消息」按钮', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(await Page());
    expect(out).toMatch(/立即运行/);
    expect(out).toMatch(/发送测试消息/);
  });

  it('含「启用报警」复选框', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(await Page());
    expect(out).toMatch(/name="enabled"/);
  });

  it('含「企业微信群通知」区块', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(await Page());
    expect(out).toMatch(/企业微信群通知/);
  });

  it('含采集范围、保留策略与定时备份三个自动化面板', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(await Page());
    expect(out).toContain('采集范围');
    expect(out).toContain('数据保留与清理');
    expect(out).toContain('定时备份');
  });
});