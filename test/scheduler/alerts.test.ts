import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { writeSetting } from '../../src/lib/settings';
import { fireWebhook } from '../../src/lib/scheduler/alerts';

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await truncateAllTables(getTestPool());
  fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fireWebhook', () => {
  it('enabled=false → 不调 fetch', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'alerts', { enabled: false, webhookUrl: 'https://x.com' });
    await fireWebhook(pool, { source: 'lottery', event: 'test', ts: '2026-08-12T00:00:00Z', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('webhookUrl=null → 不调 fetch', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'alerts', { enabled: true, webhookUrl: null });
    await fireWebhook(pool, { source: 'lottery', event: 'test', ts: '2026-08-12T00:00:00Z', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enabled + 有 URL → POST payload 形状', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'alerts', { enabled: true, webhookUrl: 'https://x.com/h' });
    await fireWebhook(pool, { source: 'lottery', event: 'job_failed', ts: '2026-08-12T00:00:00Z', data: { jobUuid: 'j' } });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://x.com/h');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      source: 'lottery',
      event: 'job_failed',
      ts: '2026-08-12T00:00:00Z',
      data: { jobUuid: 'j' },
    });
  });

  it('fetch 失败 → 不抛（仅 console.error）', async () => {
    const pool = getTestPool();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await writeSetting(pool, 'alerts', { enabled: true, webhookUrl: 'https://x.com' });
    fetchMock.mockRejectedValue(new Error('network'));
    await expect(
      fireWebhook(pool, { source: 'lottery', event: 'test', ts: 't', data: {} }),
    ).resolves.toBeUndefined();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});