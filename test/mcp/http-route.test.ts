// app/api/mcp/route.ts —— MCP Streamable HTTP 端点（无状态 JSON 模式）+ 按人发放的令牌。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { createToken } from '../../src/lib/mcp/tokens';

// after() 需要 Next 请求上下文；测试里替换为立即执行/丢弃均可
vi.mock('next/server', () => ({
  after: (fn: () => void) => { void fn; },
}));

let queryToken = '';
let manageToken = '';

function rpc(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  token: string | null = queryToken,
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

async function makeUser(email: string, role: 'admin' | 'member'): Promise<number> {
  const pool = getTestPool();
  const [info] = await pool.query(
    "INSERT INTO users (email, password_hash, role) VALUES (?, 'x', ?)",
    [email, role],
  );
  return Number((info as { insertId: number }).insertId);
}

beforeEach(async () => {
  await truncateAllTables(getTestPool());
  const pool = getTestPool();
  const memberId = await makeUser('member@test.local', 'member');
  const adminId = await makeUser('admin@test.local', 'admin');
  queryToken = (await createToken(pool, { userId: memberId, label: 'q', scope: 'query' })).token;
  manageToken = (await createToken(pool, { userId: adminId, label: 'm', scope: 'manage' })).token;
});

describe('POST /api/mcp 鉴权', () => {
  it('无 Authorization → 401', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    expect((await POST(rpc(1, 'ping', {}, null))).status).toBe(401);
  });

  it('令牌不存在 → 401', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    expect((await POST(rpc(2, 'ping', {}, 'never-issued'))).status).toBe(401);
  });

  it('有效令牌 → 放行', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    expect((await POST(rpc(3, 'ping', {}, queryToken))).status).toBe(200);
  });
});

describe('POST /api/mcp JSON-RPC', () => {
  it('initialize 握手返回 serverInfo', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(4, 'initialize', {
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
    const res = await POST(rpc(5, 'tools/call', { name: 'lottery_list_games', arguments: {} }));
    const body = await res.json() as { result: { content: Array<{ text: string }> } };
    expect(Array.isArray(JSON.parse(body.result.content[0]!.text))).toBe(true);
  });

  it('未知工具返回 isError 而非 500', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(6, 'tools/call', { name: 'nope', arguments: {} }));
    expect(res.status).toBe(200);
    const body = await res.json() as { result?: { isError?: boolean }; error?: { message: string } };
    expect(body.result?.isError === true || body.error !== undefined).toBe(true);
  });
});

describe('令牌级别：查询级 vs 管理级', () => {
  it('管理令牌 → 8 个工具全在', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(10, 'tools/list', {}, manageToken));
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

  it('查询令牌 → 只拿到 5 个只读工具（管理工具不可见）', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(11, 'tools/list'));
    const body = await res.json() as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools.map((t) => t.name).sort()).toEqual([
      'lottery_analyze_frequency',
      'lottery_get_draw',
      'lottery_get_latest_draws',
      'lottery_list_games',
      'lottery_predict',
    ]);
  });

  it('查询令牌调管理工具 → 403 并说明原因', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(12, 'tools/call', {
      name: 'lottery_trigger_collection',
      arguments: {},
    }));
    expect(res.status).toBe(403);
    const body = await res.json() as { error: string };
    expect(body.error).toContain('lottery_trigger_collection');
    expect(body.error).toContain('管理');
  });

  it('查询令牌调只读工具 → 正常放行', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(13, 'tools/call', {
      name: 'lottery_get_latest_draws',
      arguments: { game_code: 'ssq', limit: 1 },
    }));
    expect(res.status).toBe(200);
    const body = await res.json() as { result?: { isError?: boolean } };
    expect(body.result?.isError).not.toBe(true);
  });

  it('管理令牌调管理工具 → 不被 403 拦截', async () => {
    const { POST } = await import('../../app/api/mcp/route');
    const res = await POST(rpc(14, 'tools/call', {
      name: 'lottery_get_jobs',
      arguments: { limit: 1 },
    }, manageToken));
    expect(res.status).toBe(200);
  });

  it('令牌被吊销 → 立刻 401', async () => {
    const pool = getTestPool();
    const { revokeToken } = await import('../../src/lib/mcp/tokens');
    const [rows] = await pool.query('SELECT id FROM mcp_tokens WHERE token_prefix = ?', [
      queryToken.slice(0, 8),
    ]);
    await revokeToken(pool, Number((rows as Array<{ id: number }>)[0]!.id));

    const { POST } = await import('../../app/api/mcp/route');
    expect((await POST(rpc(15, 'tools/list', {}, queryToken))).status).toBe(401);
  });
});

describe('GET /api/mcp', () => {
  it('无状态模式不提供 SSE 监听 → 405', async () => {
    const { GET } = await import('../../app/api/mcp/route');
    expect((await GET()).status).toBe(405);
  });
});
