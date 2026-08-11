// test/http.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchJson, HttpError } from '../src/lib/http.js';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('fetchJson', () => {
  it('解析 JSON 且带 UA + Referer', async () => {
    const mock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    globalThis.fetch = mock as unknown as typeof fetch;

    const data = await fetchJson('https://example.com/a', 'https://example.com/referer');
    expect(data).toEqual({ ok: true });

    const [, init] = mock.mock.calls[0]!;
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers['User-Agent']).toContain('Mozilla');
    expect(headers['Referer']).toBe('https://example.com/referer');
  });

  it('空响应 → 抛 HttpError', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('', { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(fetchJson('https://x.com', 'https://x.com/r', 2)).rejects.toThrow(HttpError);
  });

  it('非 JSON → 抛 HttpError', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('<html>oops</html>', { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(fetchJson('https://x.com', 'https://x.com/r', 2)).rejects.toThrow(HttpError);
  });

  it('HTTP 500 → 重试到上限后抛错', async () => {
    const mock = vi.fn().mockResolvedValue(new Response('boom', { status: 500 }));
    globalThis.fetch = mock as unknown as typeof fetch;
    await expect(fetchJson('https://x.com', 'https://x.com/r', 2)).rejects.toThrow(HttpError);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('第一次失败第二次成功 → 返回数据', async () => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    globalThis.fetch = mock as unknown as typeof fetch;
    const data = await fetchJson('https://x.com', 'https://x.com/r', 2);
    expect(data).toEqual({ ok: true });
    expect(mock).toHaveBeenCalledTimes(2);
  });
});
