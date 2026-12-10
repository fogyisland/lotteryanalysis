// app/api/mcp/route.ts —— MCP Streamable HTTP 端点（无状态 JSON 模式）+ 令牌分级。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// after() 需要 Next 请求上下文；测试里替换为立即执行/丢弃均可
vi.mock('next/server', () => ({
  after: (fn: () => void) => { void fn; },
}));

const TOKEN = 'test-token-123';
const ADMIN_TOKEN = 'test-admin-token-456';
const savedToken = process.env.MCP_TOKEN;
const savedAdminToken = process.env.MCP_ADMIN_TOKEN;

function rpc(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  token: string | null = TOKEN,
): Request {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    // MCP Streamable HTTP 规范要求客户端声明同时接受 JSON 与 SSE
    Accept: 'application/json, text/event-stream',
  };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  return new Request('http://localhost:6660/api/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
}

beforeEach(() => {
  process.env.MCP_TOKEN = TOKEN;
  delete process.env.MCP_ADMIN_TOKEN;
});

afterEach(() => {
  if (savedToken === undefined) delete process.env.MCP_TOKEN;
  else process.env.MCP_TOKEN = savedToken;
  if (savedAdminToken === undefined) delete process.env.MCP_ADMIN_TOKEN;
  else process.env.MCP_ADMIN_TOKEN = savedAdminToken;
});

describe('POST /api/mcp 鉴权', () => {
  it('两个令牌都没配 → 503（fail-closed）', async () => {
    delete process.env.MCP_TOKEN;
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(1, 'initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' },
    }));
    expect(res.status).toBe(503);
  });

  it('只配了管理令牌 → 个人令牌请求 401（不因为少配一个就放开）', async () => {
    delete process.env.MCP_TOKEN;
    process.env.MCP_ADMIN_TOKEN = ADMIN_TOKEN;
    const { POST } = await import('../../app/api/mcp/route');
    expect((await POST(rpc(1, 'ping', {}, TOKEN))).status).toBe(401);
    expect((await POST(rpc(2, 'ping', {}, ADMIN_TOKEN))).status).toBe(200);
  });

  it('无 Authorization → 401', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const req = new Request('http://localhost:6660/api/mcp', {
      method: 'POST',
      headers: { Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect((await POST(req)).status).toBe(401);
  });

  it('token 错误 → 401', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const req = new Request('http://localhost:6660/api/mcp', {
      method: 'POST',
      headers: { Accept: 'application/json, text/event-stream', Authorization: 'Bearer wrong' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect((await POST(req)).status).toBe(401);
  });
});

describe('POST /api/mcp JSON-RPC', () => {
  it('initialize 握手返回 serverInfo', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'smoke', version: '0.0.1' },
    }));
    expect(res.status).toBe(200);
    const body = await res.json() as { result: { serverInfo: { name: string } } };
    expect(body.result.serverInfo.name).toBe('lottery-mcp-server');
  });

  it('tools/call lottery_list_games 可用', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(3, 'tools/call', { name: 'lottery_list_games', arguments: {} }));
    const body = await res.json() as { result: { content: Array<{ text: string }> } };
    expect(Array.isArray(JSON.parse(body.result.content[0]!.text))).toBe(true);
  });

  it('未知工具返回 isError 而非 500', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(4, 'tools/call', { name: 'nope', arguments: {} }));
    expect(res.status).toBe(200);
    const body = await res.json() as { result?: { isError?: boolean }; error?: { message: string } };
    expect(body.result?.isError === true || body.error !== undefined).toBe(true);
  });
});

describe('令牌分级：个人令牌 vs 管理令牌', () => {
  it('管理令牌 → 8 个工具全在', async () => {
    process.env.MCP_ADMIN_TOKEN = ADMIN_TOKEN;
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(10, 'tools/list', {}, ADMIN_TOKEN));
    const body = await res.json() as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools).toHaveLength(8);
    expect(body.result.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'lottery_list_games',
        'lottery_trigger_collection',
        'lottery_get_jobs',
        'lottery_send_wecom_notification',
      ]),
    );
  });

  it('个人令牌 → 只拿到 5 个只读工具（管理工具不可见）', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(11, 'tools/list'));
    const body = await res.json() as { result: { tools: Array<{ name: string }> } };
    const names = body.result.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'lottery_analyze_frequency',
      'lottery_get_draw',
      'lottery_get_latest_draws',
      'lottery_list_games',
      'lottery_predict',
    ]);
  });

  it('个人令牌调管理工具 → 403 并说明原因', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(12, 'tools/call', {
      name: 'lottery_trigger_collection',
      arguments: {},
    }));
    expect(res.status).toBe(403);
    const body = await res.json() as { error: string };
    expect(body.error).toContain('lottery_trigger_collection');
    expect(body.error).toContain('MCP_ADMIN_TOKEN');
  });

  it('个人令牌调只读工具 → 正常放行', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(13, 'tools/call', {
      name: 'lottery_get_latest_draws',
      arguments: { game_code: 'ssq', limit: 1 },
    }));
    expect(res.status).toBe(200);
    const body = await res.json() as { result?: { isError?: boolean } };
    expect(body.result?.isError).not.toBe(true);
  });

  it('管理令牌调管理工具 → 不被 403 拦截（走到 SDK）', async () => {
    process.env.MCP_ADMIN_TOKEN = ADMIN_TOKEN;
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(14, 'tools/call', {
      name: 'lottery_get_jobs',
      arguments: { limit: 1 },
    }, ADMIN_TOKEN));
    expect(res.status).toBe(200);
  });
});

describe('GET /api/mcp', () => {
  it('无状态模式不提供 SSE 监听 → 405', async () => {
    const { GET } = await import('../../app/api/mcp/route');
    expect((await GET()).status).toBe(405);
  });
});
