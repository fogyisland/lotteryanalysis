import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import { writeSetting } from '../../src/lib/settings';
import { fireWebhook } from '../../src/lib/scheduler/alerts';
import type { Db } from '../../src/lib/db/client';

let tmp: string;
let db: Db;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'alerts-'));
  db = openDb(join(tmp, 'test.db'));
  fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('fireWebhook', () => {
  it('enabled=false → 不调 fetch', async () => {
    writeSetting(db, 'alerts', { enabled: false, webhookUrl: 'https://x.com' });
    await fireWebhook(db, { source: 'lottery', event: 'test', ts: '2026-08-12T00:00:00Z', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('webhookUrl=null → 不调 fetch', async () => {
    writeSetting(db, 'alerts', { enabled: true, webhookUrl: null });
    await fireWebhook(db, { source: 'lottery', event: 'test', ts: '2026-08-12T00:00:00Z', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enabled + 有 URL → POST payload 形状', async () => {
    writeSetting(db, 'alerts', { enabled: true, webhookUrl: 'https://x.com/h' });
    await fireWebhook(db, { source: 'lottery', event: 'job_failed', ts: '2026-08-12T00:00:00Z', data: { jobUuid: 'j' } });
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
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    writeSetting(db, 'alerts', { enabled: true, webhookUrl: 'https://x.com' });
    fetchMock.mockRejectedValue(new Error('network'));
    await expect(
      fireWebhook(db, { source: 'lottery', event: 'test', ts: 't', data: {} }),
    ).resolves.toBeUndefined();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});