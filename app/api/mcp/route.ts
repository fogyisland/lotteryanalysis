// MCP Streamable HTTP 端点（stateless JSON 模式）。
//
// 把 MCP Server 挂在 Web 应用上，供远程 AI 客户端通过 URL 连接：
//   POST http://<host>:6660/api/mcp
//   Authorization: Bearer <MCP_TOKEN>          ← 个人令牌（只读工具）
//   Authorization: Bearer <MCP_ADMIN_TOKEN>    ← 管理令牌（全部工具）
//
// 鉴权分级（见 src/lib/mcp/scopes.ts）：
//   · 个人令牌只能拿到查询类工具（查彩种、查开奖、频次、预测）；
//   · 触发采集 / 查采集任务 / 发企微属服务器管理动作，只有管理令牌能调。
//   · 两个令牌都没配 → 503 fail-closed（这个端点能触发采集与外部推送，
//     绝不默认开放）。本地 stdio 版（npm run mcp）无需 token。
//
// 模式说明：无状态（sessionIdGenerator: undefined），每次请求独立创建
// server + transport，请求结束即释放；enableJsonResponse 用普通 JSON
// 响应而非 SSE 流，客户端最简单。SDK 不要求同一实例上的 initialize
// 前置握手，因此无状态模式下 tools/call 可独立到达。

import { after } from 'next/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createMcpServer } from '../../../src/lib/mcp/server';
import { resolveMcpScope, mcpTokensUnconfigured, toolScope, type McpScope } from '../../../src/lib/mcp/scopes';

function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * 鉴权：返回令牌级别，或一个该直接返回的响应。
 *
 * 顺序很重要：先看「两个令牌都没配」（503 fail-closed），再看是否匹配。
 */
function checkAuth(request: Request): { scope: McpScope } | { blocked: Response } {
  if (mcpTokensUnconfigured()) {
    return {
      blocked: jsonError(
        503,
        'MCP 端点未启用：未配置 MCP_TOKEN（个人令牌）与 MCP_ADMIN_TOKEN（管理令牌）',
      ),
    };
  }
  const scope = resolveMcpScope(request.headers.get('authorization'));
  if (!scope) {
    return {
      blocked: jsonError(
        401,
        '未授权：请求头需携带 Authorization: Bearer <MCP_TOKEN>（个人令牌）' +
          ' 或 <MCP_ADMIN_TOKEN>（管理令牌）',
      ),
    };
  }
  return { scope };
}

/**
 * 个人令牌越权调管理工具 → 403，并说清楚为什么。
 *
 * 拦在 SDK 之前是有意的：SDK 的默认表现是「工具未注册」（Unknown tool），
 * 客户端只会看到一句没有指向性的报错。这里直接告诉它「这是管理级工具，
 * 请用管理令牌」。
 */
async function checkToolScope(request: Request, scope: McpScope): Promise<Response | null> {
  if (scope === 'admin') return null;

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
  if (toolScope(name) === 'admin') {
    return jsonError(
      403,
      `工具 ${name} 属于管理级（服务器管理动作），个人令牌无权调用：` +
        '请改用管理令牌（Authorization: Bearer <MCP_ADMIN_TOKEN>）',
    );
  }
  return null;
}

async function handle(request: Request): Promise<Response> {
  const auth = checkAuth(request);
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
