import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { writeSetting, getNotifyConfig } from '../../src/lib/settings';
import { dispatchWecom, hasSubscribers, notifyManual } from '../../src/lib/notify/dispatch';
import { fireWebhook } from '../../src/lib/scheduler/alerts';
import type { WecomChannel } from '../../src/lib/notify/types';

let fetchMock: ReturnType<typeof vi.fn>;

function channel(over: Partial<WecomChannel> = {}): WecomChannel {
  return {
    id: 'ch1',
    name: '群1',
    webhookUrl: 'https://qyapi.weixin.qq.com/send?key=1',
    enabled: true,
    events: ['new_draw'],
    ...over,
  };
}

beforeEach(async () => {
  await truncateAllTables(getTestPool());
  fetchMock = vi.fn().mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }))),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getNotifyConfig 解析容错', () => {
  it('空表 → 默认空频道', async () => {
    expect(await getNotifyConfig(getTestPool())).toEqual({ channels: [] });
  });

  it('坏 JSON → 回退默认', async () => {
    const pool = getTestPool();
    await pool.query(`INSERT INTO settings(\`key\`, value) VALUES('notify', ?)`, ['not-json-{']);
    expect(await getNotifyConfig(pool)).toEqual({ channels: [] });
  });

  it('频道字段非法 → 回退默认', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'notify', {
      channels: [{ id: 'c1', name: 'x', webhookUrl: 'ftp://bad', enabled: true, events: [] }],
    });
    expect(await getNotifyConfig(pool)).toEqual({ channels: [] });
  });

  it('未知事件 → 回退默认', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'notify', {
      channels: [{ id: 'c1', name: 'x', webhookUrl: 'https://x.com', enabled: true, events: ['nope'] }],
    });
    expect(await getNotifyConfig(pool)).toEqual({ channels: [] });
  });

  it('合法配置 → 原样读回', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'notify', { channels: [channel()] });
    expect(await getNotifyConfig(pool)).toEqual({ channels: [channel()] });
  });
});

describe('dispatchWecom 扇出', () => {
  it('无频道 → 不调 fetch', async () => {
    await dispatchWecom(getTestPool(), { source: 'lottery', event: 'new_draw', ts: 't', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('频道 disabled → 不发', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'notify', { channels: [channel({ enabled: false })] });
    await dispatchWecom(pool, { source: 'lottery', event: 'new_draw', ts: 't', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('事件不匹配 → 不发', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'notify', { channels: [channel({ events: ['predict'] })] });
    await dispatchWecom(pool, { source: 'lottery', event: 'new_draw', ts: 't', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('多频道各自订阅 → 只发到匹配频道', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'notify', {
      channels: [
        channel({ id: 'a', webhookUrl: 'https://a.com', events: ['new_draw'] }),
        channel({ id: 'b', webhookUrl: 'https://b.com', events: ['predict'] }),
      ],
    });
    await dispatchWecom(pool, {
      source: 'lottery', event: 'new_draw', ts: 't',
      data: { gameName: '双色球', issue: '2026080', drawDate: '2026-08-20', numbersMain: [1, 2, 3, 4, 5, 6], numbersSpecial: [9], newCount: 1 },
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://a.com');
    const body = JSON.parse(init.body as string);
    expect(body.markdown.content).toContain('最新开奖');
    expect(body.markdown.content).toContain('2026080');
  });

  it('单频道失败不影响其他频道', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = getTestPool();
    await writeSetting(pool, 'notify', {
      channels: [
        channel({ id: 'bad', webhookUrl: 'https://bad.com', events: ['new_draw'] }),
        channel({ id: 'good', webhookUrl: 'https://good.com', events: ['new_draw'] }),
      ],
    });
    fetchMock.mockImplementation((url: string) =>
      url === 'https://bad.com'
        ? Promise.reject(new Error('down'))
        : Promise.resolve(new Response(JSON.stringify({ errcode: 0 }))),
    );
    await expect(
      dispatchWecom(pool, { source: 'lottery', event: 'new_draw', ts: 't', data: {} }),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    errSpy.mockRestore();
  });
});

describe('hasSubscribers', () => {
  it('按事件判断是否存在启用频道', async () => {
    const pool = getTestPool();
    expect(await hasSubscribers(pool, 'predict')).toBe(false);
    await writeSetting(pool, 'notify', { channels: [channel({ events: ['predict'] })] });
    expect(await hasSubscribers(pool, 'predict')).toBe(true);
    expect(await hasSubscribers(pool, 'new_draw')).toBe(false);
  });
});

describe('notifyManual 自定义推送', () => {
  it('指定 channel_id → 发到该频道（忽略事件订阅）', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'notify', {
      channels: [
        channel({ id: 'a', webhookUrl: 'https://a.com', events: [] }),
        channel({ id: 'b', webhookUrl: 'https://b.com', events: ['manual'] }),
      ],
    });
    const r = await notifyManual(pool, '自定义标题', '自定义内容', 'a');
    expect(r).toEqual({ sent: 1, failed: 0 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://a.com');
    expect((JSON.parse(init.body as string)).markdown.content).toContain('自定义标题');
  });

  it('不指定频道 → 只发给订阅 manual 的频道', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'notify', {
      channels: [
        channel({ id: 'a', webhookUrl: 'https://a.com', events: [] }),
        channel({ id: 'b', webhookUrl: 'https://b.com', events: ['manual'] }),
      ],
    });
    const r = await notifyManual(pool, 't', 'c');
    expect(r).toEqual({ sent: 1, failed: 0 });
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('https://b.com');
  });

  it('发送失败计入 failed', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ errcode: 1, errmsg: 'bad' })));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = getTestPool();
    await writeSetting(pool, 'notify', { channels: [channel({ events: ['manual'] })] });
    const r = await notifyManual(pool, 't', 'c');
    expect(r).toEqual({ sent: 0, failed: 1 });
    errSpy.mockRestore();
  });
});

describe('fireWebhook 与企业微信联动', () => {
  it('旧 webhook 与企业微信频道同时触发', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'alerts', { enabled: true, webhookUrl: 'https://legacy.com' });
    await writeSetting(pool, 'notify', { channels: [channel({ events: ['test'] })] });
    await fireWebhook(pool, { source: 'lottery', event: 'test', ts: 't', data: { message: 'hi' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const urls = fetchMock.mock.calls.map((c) => (c as [string])[0]);
    expect(urls).toContain('https://legacy.com');
    expect(urls).toContain('https://qyapi.weixin.qq.com/send?key=1');
  });

  it('仅配置企业微信频道时也推送（旧 webhook 未启用不影响）', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'alerts', { enabled: false, webhookUrl: null });
    await writeSetting(pool, 'notify', { channels: [channel({ events: ['watchdog'] })] });
    await fireWebhook(pool, { source: 'lottery', event: 'watchdog', ts: 't', data: { gameCode: 'ssq' } });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
