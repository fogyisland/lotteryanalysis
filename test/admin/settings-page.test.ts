import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import * as session from '../../src/lib/auth/session';
import { openDb } from '../../src/lib/db/client';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

function html(el: React.ReactElement): string {
  return renderToString(el).replace(/<!--[\s\S]*?-->/g, '');
}

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'settings-page-'));
  process.env.LOTTERY_DB = join(tmp, 'test.db');
  // ensure settings table exists so getScheduleTime/getAlertsConfig/getPollIntervals don't crash
  const setup = openDb(process.env.LOTTERY_DB);
  try {
    setup.exec(`CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  } finally {
    setup.close();
  }
  vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
});

afterEach(() => {
  delete process.env.LOTTERY_DB;
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('/admin/settings SSR', () => {
  it('渲染含 fireAt / webhookUrl / logPollMs / heartbeatMs 四个字段及默认值', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(createElement(Page));
    expect(out).toMatch(/name="fireAt"/);
    expect(out).toMatch(/value="02:30"/);
    expect(out).toMatch(/name="webhookUrl"/);
    expect(out).toMatch(/name="logPollMs"/);
    expect(out).toMatch(/value="250"/);
    expect(out).toMatch(/name="heartbeatMs"/);
    expect(out).toMatch(/value="15000"/);
  });

  it('含「立即运行」按钮与「发送测试消息」按钮', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(createElement(Page));
    expect(out).toMatch(/立即运行/);
    expect(out).toMatch(/发送测试消息/);
  });

  it('含「启用报警」复选框', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(createElement(Page));
    expect(out).toMatch(/name="enabled"/);
  });
});