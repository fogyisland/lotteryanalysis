// MCP Streamable HTTP 端点（stateless JSON 模式）。
//
// 把 MCP Server 挂在 Web 应用上，供 AI 客户端通过 URL 连接：
//   POST http://<host>:6660/api/mcp
//   Authorization: Bearer <令牌>
//
// 令牌按人发放（不是环境变量）：
//   · 普通用户自助生成「查询级」令牌 → 5 个只读工具（查开奖、频次、预测）
//   · admin 角色生成「管理级」令牌 → 全部 8 个（含触发采集、查任务、发企微）
//   令牌在库里（mcp_tokens），明文只在创建时给一次，默认 90 天过期，可随时吊销。
//   详见 src/lib/mcp/tokens.ts 与 docs/mcp.md。
//
// 鉴权失败一律 401（令牌不存在 / 已吊销 / 已过期 / 角色不符）；
// 数据库查不动时 503 —— fail-closed，宁可拒绝服务也不能放行。
//
// 模式说明：无状态（sessionIdGenerator: undefined），每次请求独立创建
// server + transport，请求结束即释放；enableJsonResponse 用普通 JSON
// 响应而非 SSE 流，客户端最简单。SDK 不要求同一实例上的 initialize
// 前置握手，因此无状态模式下 tools/call 可独立到达。

import { after } from 'next/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createMcpServer } from '../../../src/lib/mcp/server';
import { pool } from '../../../src/lib/db/client';
import { extractBearerToken, resolveToken } from '../../../src/lib/mcp/tokens';
import { toolScope, type McpScope } from '../../../src/lib/mcp/scopes';

function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * 鉴权：拿令牌换身份与级别。
 *
 * 返回 { scope } 表示放行；返回 { blocked } 表示该直接回给客户端。
 */
async function checkAuth(
  request: Request,
): Promise<{ scope: McpScope } | { blocked: Response }> {
  const token = extractBearerToken(request.headers.get('authorization'));
  if (!token) {
    return {
      blocked: jsonError(
        401,
        '未授权：请求头需携带 Authorization: Bearer <令牌>（在个人空间「MCP 令牌」页生成）',
      ),
    };
  }
  try {
    const resolved = await resolveToken(pool, token);
    if (!resolved) {
      return {
        blocked: jsonError(
          401,
          '未授权：令牌不存在、已吊销、已过期，或持有人已不具备该级别权限',
        ),
      };
    }
    return { scope: resolved.scope };
  } catch (error) {
    // 查库失败不能当成「放行」——fail-closed。
    console.error('[mcp] 校验令牌失败：', error);
    return { blocked: jsonError(503, 'MCP 端点暂时不可用：令牌校验失败，请稍后重试') };
  }
}

/**
 * 查询级令牌越权调管理工具 → 403，并说清楚为什么。
 *
 * 拦在 SDK 之前是有意的：SDK 的默认表现是「工具未注册」（Unknown tool），
 * 客户端只会看到一句没有指向性的报错。这里直接告诉它「这是管理级工具，
 * 请用管理令牌」。
 */
async function checkToolScope(request: Request, scope: McpScope): Promise<Response | null> {
  if (scope === 'manage') return null;

  let payload: { method?: string; params?: { name?: string } };
  try {
    // clone()：读一份副本来判断，原 body 留给 transport。
    payload = await request.clone().json();
  } catch {
    return null; // 不是 JSON（批量请求或畸形）→ 交给 SDK 自己报错
  }
  if (payload?.method !== 'tools/call') return null;
  const name = payload.params?.name;
  if (!name) return null;
  if (toolScope(name) === 'manage') {
    return jsonError(
      403,
      `工具 ${name} 属于管理级（服务器管理动作），查询令牌无权调用：` +
        '请用管理令牌（admin 角色在「MCP 令牌」页生成）',
    );
  }
  return null;
}

async function handle(request: Request): Promise<Response> {
  const auth = await checkAuth(request);
  if ('blocked' in auth) return auth.blocked;

  const scopeBlocked = await checkToolScope(request, auth.scope);
  if (scopeBlocked) return scopeBlocked;

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createMcpServer(auth.scope);
  await server.connect(transport);
  // 响应发送完毕后再释放 transport（避免关闭正在写出的响应体）
  after(() => {
    void transport.close();
  });
  return transport.handleRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handle(request);
}

// 无状态 JSON 模式：不提供 SSE 监听（GET）与会话终止（DELETE），
// 显式 405，让客户端走纯 JSON 请求/响应即可（MCP 规范允许）。
export async function GET(): Promise<Response> {
  return jsonError(405, 'Method Not Allowed：本端点为无状态 JSON 模式，仅支持 POST');
}

export async function DELETE(): Promise<Response> {
  return jsonError(405, 'Method Not Allowed：本端点为无状态 JSON 模式，仅支持 POST');
}
