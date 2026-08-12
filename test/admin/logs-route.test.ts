import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import * as session from '../../src/lib/auth/session';
import * as dbClient from '../../src/lib/db/client';
import * as jobsDb from '../../src/lib/jobs/db';
import * as logStream from '../../src/lib/jobs/log-stream';

const VALID_SESSION = { userId: 1, email: 'a@b.c', createdAt: 1 };

// 32 字节 SESSION_SECRET，session 模块导入时读 env
process.env.SESSION_SECRET = 'a'.repeat(64);

function makeReq(path: string): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:6660'));
}

describe('/admin/logs/[jobUuid]/stream SSE 多行 data 字段编码', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('多行日志每行变成独立 data: 字段，end 事件正常发送', async () => {
    // mock session → 登录态
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);

    // mock openDb：返回任意对象即可（getJob 是 spyOn 后不会真的读 db）
    const fakeDb = { close: () => undefined } as unknown as dbClient.Db;
    vi.spyOn(dbClient, 'openDb').mockReturnValue(fakeDb);

    // mock getJob：terminal 状态跳过 tail 循环
    vi.spyOn(jobsDb, 'getJob').mockReturnValue({
      id: 1,
      jobUuid: 'j-1',
      gameCode: 'ssq',
      scope: 'single',
      batchId: 'b1',
      status: 'done',
      triggerUserId: 1,
      startedAt: '2026-08-12T10:00:00Z',
      finishedAt: '2026-08-12T10:00:12Z',
      pid: null,
      logPath: 'data/raw/ssq/.log/abc.log',
      exitCode: 0,
      error: null,
      options: {},
    });

    // mock readLogFrom：返回多行内容
    vi.spyOn(logStream, 'readLogFrom').mockResolvedValue({
      content: 'line1\nline2\nline3\n',
      newOffset: 18,
      fileExists: true,
    });

    const { GET } = await import('../../app/admin/logs/[jobUuid]/stream/route');
    const res = await GET(
      makeReq('/admin/logs/j-1/stream'),
      { params: Promise.resolve({ jobUuid: 'j-1' }) },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
    expect(res.headers.get('X-Accel-Buffering')).toBe('no');

    const body = res.body;
    expect(body).not.toBeNull();
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();

    // 多行内容应被切分为独立的 data: 字段（每个 LF 起新一行）
    // 尾部 \n 经 split 后产生一个空 data: 行，是 EventSource 会自动 trim 的合法 SSE 行为
    expect(text).toBe('event: data\ndata: line1\ndata: line2\ndata: line3\ndata: \n\nevent: end\ndata: done\n\n');
    // 防止「一行裸 data 紧跟空行被解释成事件名」的反向回归：
    // 不应出现没有 data: 前缀的「纯日志行」
    expect(text).not.toMatch(/\nline[12]\n/);
  });
});