import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as session from '../../src/lib/auth/session';
import * as runSched from '../../src/lib/scheduler/run-scheduled';
import * as runner from '../../src/lib/jobs/runner';
import { writeSetting } from '../../src/lib/settings';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';

// revalidatePath requires a Next request context; under Vitest there is none,
// so make it a no-op (matches the existing vi.mock('next/navigation', …) pattern).
vi.mock('next/cache', () => ({
  revalidatePath: () => {},
}));
// 摘除邮件模块（nodemailer）以减小导入开销
vi.mock('../../src/lib/notify/email', () => ({
  sendEmail: vi.fn(async () => ({ ok: true })),
  sendAlertEmail: vi.fn(async () => ({ ok: true })),
}));

const VALID_SESSION = { userId: 1, email: 'a@b.c', role: 'admin' as const, createdAt: 1 };

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('saveSettingsAction', () => {
  function fd(entries: Record<string, string>): FormData {
    const f = new FormData();
    for (const [k, v] of Object.entries(entries)) f.set(k, v);
    return f;
  }

  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { saveSettingsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({ fireAt: '02:30' }));
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('合法全部字段 → ok', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '03:15', enabled: 'on', webhookUrl: 'https://x.com',
      logPollMs: '300', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: true });
  });

  it('fireAt 不是 HH:MM → invalid_fire_at', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '25:99', enabled: '', webhookUrl: '',
      logPollMs: '300', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: false, error: 'invalid_fire_at' });
  });

  it('webhookUrl 非 http(s) 开头 → invalid_webhook_url', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '02:30', enabled: '', webhookUrl: 'ftp://x',
      logPollMs: '300', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: false, error: 'invalid_webhook_url' });
  });

  it('webhookUrl 空 → 视为 null（合法）', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '02:30', enabled: '', webhookUrl: '',
      logPollMs: '300', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: true });
  });

  it('间隔越界（< 50 或 > 60000）→ invalid_interval', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '02:30', enabled: '', webhookUrl: '',
      logPollMs: '10', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: false, error: 'invalid_interval' });
  });
});

describe('runNowAction', () => {
  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { runNowAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await runNowAction();
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('成功 → 返回 jobUuids', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({
      jobUuids: ['j1', 'j2'], skippedGames: [],
    });
    const { runNowAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await runNowAction();
    expect(r).toEqual({ ok: true, jobUuids: ['j1', 'j2'] });
  });

  it('runScheduledCollect 抛 JobRunningError → job_running + existingJobUuid', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(runSched, 'runScheduledCollect').mockRejectedValue(
      new runner.JobRunningError('existing-uuid'),
    );
    const { runNowAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await runNowAction();
    expect(r).toEqual({ ok: false, error: 'job_running', existingJobUuid: 'existing-uuid' });
  });
});

describe('sendTestAlertAction', () => {
  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { sendTestAlertAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendTestAlertAction();
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('有 webhookUrl → 调 fireWebhook 并 ok', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const pool = getTestPool();
    await writeSetting(pool, 'alerts', { enabled: true, webhookUrl: 'https://x.com' });
    const spy = vi.spyOn(
      await import('../../src/lib/scheduler/alerts'),
      'fireWebhook',
    ).mockResolvedValue();
    const { sendTestAlertAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendTestAlertAction();
    expect(spy).toHaveBeenCalledOnce();
    expect(r.ok).toBe(true);
  });

  it('无 webhookUrl → no_webhook_url（即使 enabled=true）', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const pool = getTestPool();
    await writeSetting(pool, 'alerts', { enabled: true, webhookUrl: null });
    const { sendTestAlertAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendTestAlertAction();
    expect(r).toEqual({ ok: false, error: 'no_webhook_url' });
  });
});