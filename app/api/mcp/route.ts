// MCP Streamable HTTP 端点（stateless JSON 模式）。
//
// 把 MCP Server 挂在 Web 应用上，供远程 AI 客户端通过 URL 连接：
//   POST http://<host>:6660/api/mcp
//   Authorization: Bearer <MCP_TOKEN>
//
// 鉴权：必须携带 MCP_TOKEN 的 Bearer 请求头。MCP_TOKEN 未配置时拒绝服务
// （fail-closed）——本端点暴露触发采集、推送企业微信通知等写操作，
// 绝不默认开放。本地 stdio 版（npm run mcp）无需 token。
//
// 模式说明：无状态（sessionIdGenerator: undefined），每次请求独立创建
// server + transport，请求结束即释放；enableJsonResponse 用普通 JSON
// 响应而非 SSE 流，客户端最简单。SDK 不要求同一实例上的 initialize
// 前置握手，因此无状态模式下 tools/call 可独立到达。

import { after } from 'next/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createMcpServer } from '../../../src/lib/mcp/server';

function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function checkAuth(request: Request): Response | null {
  const token = process.env.MCP_TOKEN;
  if (!token) {
    return jsonError(503, 'MCP_TOKEN 未配置：请在 .env.local 设置 MCP_TOKEN 并重启服务');
  }
  const auth = request.headers.get('authorization') ?? '';
  if (auth !== `Bearer ${token}`) {
    return jsonError(401, '未授权：请求头需携带 Authorization: Bearer <MCP_TOKEN>');
  }
  return null;
}

async function handle(request: Request): Promise<Response> {
  const blocked = checkAuth(request);
  if (blocked) return blocked;

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createMcpServer();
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
