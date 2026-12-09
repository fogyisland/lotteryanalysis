// app/api/mcp/route.ts —— MCP Streamable HTTP 端点（无状态 JSON 模式）。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// after() 需要 Next 请求上下文；测试里替换为立即执行/丢弃均可
vi.mock('next/server', () => ({
  after: (fn: () => void) => { void fn; },
}));

const TOKEN = 'test-token-123';
const savedToken = process.env.MCP_TOKEN;

function rpc(id: number, method: string, params: Record<string, unknown> = {}): Request {
  return new Request('http://localhost:6660/api/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // MCP Streamable HTTP 规范要求客户端声明同时接受 JSON 与 SSE
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
}

beforeEach(() => {
  process.env.MCP_TOKEN = TOKEN;
});

afterEach(() => {
  if (savedToken === undefined) delete process.env.MCP_TOKEN;
  else process.env.MCP_TOKEN = savedToken;
});

describe('POST /api/mcp 鉴权', () => {
  it('MCP_TOKEN 未配置 → 503（fail-closed）', async () => {
    delete process.env.MCP_TOKEN;
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(1, 'initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' },
    }));
    expect(res.status).toBe(503);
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

  it('tools/list 返回 8 个工具', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(2, 'tools/list'));
    const body = await res.json() as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools.map((t) => t.name)).toContain('lottery_list_games');
    expect(body.result.tools).toHaveLength(8);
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

describe('GET /api/mcp', () => {
  it('无状态模式不提供 SSE 监听 → 405', async () => {
    const { GET } = await import('../../app/api/mcp/route');
    expect((await GET()).status).toBe(405);
  });
});
