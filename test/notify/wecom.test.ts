import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { sendWecom, formatWecomContent } from '../../src/lib/notify/wecom';

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' })));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('formatWecomContent', () => {
  it('拼接标题与正文', () => {
    expect(formatWecomContent('标题', '正文')).toBe('### 标题\n正文');
  });

  it('超长内容截断并加省略标记', () => {
    const out = formatWecomContent('标题', 'x'.repeat(5000));
    expect(out.length).toBeLessThan(5000);
    expect(out).toMatch(/已截断/);
  });
});

describe('sendWecom', () => {
  it('POST markdown 消息体（msgtype=markdown）', async () => {
    const r = await sendWecom('https://qyapi.weixin.qq.com/x', '标题', '正文');
    expect(r).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://qyapi.weixin.qq.com/x');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(body.msgtype).toBe('markdown');
    expect(body.markdown.content).toBe('### 标题\n正文');
  });

  it('errcode != 0 → ok:false（HTTP 200 也算业务失败）', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ errcode: 93000, errmsg: 'invalid webhook url' })));
    const r = await sendWecom('https://x.com', 't', 'c');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid webhook url');
  });

  it('HTTP 非 200 → ok:false', async () => {
    fetchMock.mockResolvedValue(new Response('bad', { status: 500 }));
    const r = await sendWecom('https://x.com', 't', 'c');
    expect(r).toEqual({ ok: false, error: 'http_500' });
  });

  it('网络异常 → ok:false 且不抛', async () => {
    fetchMock.mockRejectedValue(new Error('network'));
    const r = await sendWecom('https://x.com', 't', 'c');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('network');
  });

  it('响应不是 JSON → ok:false', async () => {
    fetchMock.mockResolvedValue(new Response('<html>oops</html>'));
    const r = await sendWecom('https://x.com', 't', 'c');
    expect(r).toEqual({ ok: false, error: 'bad_response' });
  });
});
