import '../_lib/mock-client.js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import * as adminApi from '../../src/lib/auth/admin-api';
import * as jobsDb from '../../src/lib/jobs/db';
import * as logStream from '../../src/lib/jobs/log-stream';

const VALID_SESSION = { userId: 1, email: 'a@b.c', role: 'admin' as const, createdAt: 1 };

// 32 字节 SESSION_SECRET，session 模块导入时读 env
process.env.SESSION_SECRET = 'a'.repeat(64);

function makeReq(path: string): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:6660'));
}

describe('/admin/logs/[jobUuid]/stream SSE 多行 data 字段编码', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['content', 'error'] as const)('日志流只输出预期的事件和数据：%s', async (scenario) => {
    // mock 管理员登录态
    vi.spyOn(adminApi, 'getAdminSession').mockResolvedValue(VALID_SESSION);

    // mock getJob：terminal 状态跳过 tail 循环
    vi.spyOn(jobsDb, 'getJob').mockResolvedValue({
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

    const readLog = vi.spyOn(logStream, 'readLogFrom');
    const privateError = new Error('unexpected filesystem error: /srv/lottery/private.log');
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    if (scenario === 'error') {
      readLog.mockRejectedValue(privateError);
    } else {
      readLog.mockResolvedValue({
        content: 'line1\r\nline2\rline3\n',
        newOffset: 19,
        fileExists: true,
      });
    }

    const { GET } = await import('../../app/admin/logs/[jobUuid]/stream/route');
    const res = await GET(
      makeReq('/admin/logs/j-1/stream'),
      { params: Promise.resolve({ jobUuid: 'j-1' }) },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
    expect(res.headers.get('X-Accel-Buffering')).toBe('no');
    expect(res.headers.get('Cache-Control')).toBe('no-store, no-transform');

    const text = await res.text();
    if (scenario === 'error') {
      expect(text).toBe('event: error\ndata: 暂时无法读取任务日志，请查看服务端日志。\n\n');
      expect(logError).toHaveBeenCalledWith('[admin/logs] 读取任务日志失败', privateError);
    } else {
      expect(text).toBe('event: data\ndata: line1\ndata: line2\ndata: line3\ndata: \n\nevent: end\ndata: done\n\n');
    }
  });
});
