import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as session from '../../src/lib/auth/session';
import { getNotifyConfig, writeSetting } from '../../src/lib/settings';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';

// revalidatePath requires a Next request context; under Vitest there is none.
vi.mock('next/cache', () => ({
  revalidatePath: () => {},
}));
// 本文件测企微动作，摘除邮件模块（nodemailer）以减小导入开销、提升稳定性
vi.mock('../../src/lib/notify/email', () => ({
  sendEmail: vi.fn(async () => ({ ok: true })),
  sendAlertEmail: vi.fn(async () => ({ ok: true })),
}));

const VALID_SESSION = { userId: 1, email: 'a@b.c', role: 'admin' as const, createdAt: 1 };

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await truncateAllTables(getTestPool());
  fetchMock = vi.fn().mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }))),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('saveWecomChannelsAction', () => {
  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction('[]');
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('非法 JSON → invalid_payload', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction('not-json');
    expect(r).toEqual({ ok: false, error: 'invalid_payload' });
  });

  it('不是数组 → invalid_payload', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction('{"a":1}');
    expect(r).toEqual({ ok: false, error: 'invalid_payload' });
  });

  it('超过 10 个频道 → too_many_channels', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const many = Array.from({ length: 11 }, (_, i) => ({
      id: `c${i}`, name: 'x', webhookUrl: 'https://x.com', enabled: true, events: [],
    }));
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction(JSON.stringify(many));
    expect(r).toEqual({ ok: false, error: 'too_many_channels' });
  });

  it('webhookUrl 非 http(s) → invalid_channel', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const bad = [{ id: 'c1', name: 'x', webhookUrl: 'ftp://x', enabled: true, events: [] }];
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction(JSON.stringify(bad));
    expect(r).toEqual({ ok: false, error: 'invalid_channel' });
  });

  it('未知事件 → invalid_channel', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const bad = [{ id: 'c1', name: 'x', webhookUrl: 'https://x.com', enabled: true, events: ['nope'] }];
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction(JSON.stringify(bad));
    expect(r).toEqual({ ok: false, error: 'invalid_channel' });
  });

  it('频道 id 重复 → invalid_channel', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const dup = [
      { id: 'c1', name: 'x', webhookUrl: 'https://x.com', enabled: true, events: [] },
      { id: 'c1', name: 'y', webhookUrl: 'https://y.com', enabled: true, events: [] },
    ];
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction(JSON.stringify(dup));
    expect(r).toEqual({ ok: false, error: 'invalid_channel' });
  });

  it('合法配置 → 保存并读回（事件去重）', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const good = [{
      id: 'ch_a', name: ' 告警群 ', webhookUrl: 'https://qyapi.weixin.qq.com/x',
      enabled: true, events: ['new_draw', 'new_draw', 'predict'],
    }];
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction(JSON.stringify(good));
    expect(r).toEqual({ ok: true });
    const cfg = await getNotifyConfig(getTestPool());
    expect(cfg.channels).toEqual([{
      id: 'ch_a', name: '告警群', webhookUrl: 'https://qyapi.weixin.qq.com/x',
      enabled: true, events: ['new_draw', 'predict'],
    }]);
  });

  it('空数组 → 清空全部频道', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    await writeSetting(getTestPool(), 'notify', {
      channels: [{ id: 'x', name: 'x', webhookUrl: 'https://x.com', enabled: true, events: [] }],
    });
    const { saveWecomChannelsAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await saveWecomChannelsAction('[]');
    expect(r).toEqual({ ok: true });
    expect(await getNotifyConfig(getTestPool())).toEqual({ channels: [] });
  });
});

describe('sendWecomChannelTestAction', () => {
  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { sendWecomChannelTestAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendWecomChannelTestAction('ch1');
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('频道不存在 → no_channel', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { sendWecomChannelTestAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendWecomChannelTestAction('missing');
    expect(r).toEqual({ ok: false, error: 'no_channel' });
  });

  it('存在频道 → 发送成功并 ok', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    await writeSetting(getTestPool(), 'notify', {
      channels: [{
        id: 'ch1', name: '群1', webhookUrl: 'https://qyapi.weixin.qq.com/send?key=1',
        enabled: true, events: [],
      }],
    });
    const { sendWecomChannelTestAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendWecomChannelTestAction('ch1');
    expect(r).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://qyapi.weixin.qq.com/send?key=1');
    expect((JSON.parse(init.body as string)).markdown.content).toContain('测试消息');
  });

  it('企业微信返回 errcode!=0 → send_failed', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ errcode: 93000, errmsg: 'bad' })));
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    await writeSetting(getTestPool(), 'notify', {
      channels: [{
        id: 'ch1', name: '群1', webhookUrl: 'https://qyapi.weixin.qq.com/send?key=1',
        enabled: true, events: [],
      }],
    });
    const { sendWecomChannelTestAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendWecomChannelTestAction('ch1');
    expect(r).toEqual({ ok: false, error: 'send_failed' });
  });
});

describe('sendTestAlertAction 与企业微信', () => {
  it('仅配置企业微信 test 频道也可发测试（不再要求旧 webhook）', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    await writeSetting(getTestPool(), 'notify', {
      channels: [{
        id: 'ch1', name: '群1', webhookUrl: 'https://qyapi.weixin.qq.com/send?key=1',
        enabled: true, events: ['test'],
      }],
    });
    const { sendTestAlertAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendTestAlertAction();
    expect(r).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('两个通道都没配 → no_webhook_url', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { sendTestAlertAction } = await import('../../app/admin/(authed)/settings/actions');
    const r = await sendTestAlertAction();
    expect(r).toEqual({ ok: false, error: 'no_webhook_url' });
  });
});
