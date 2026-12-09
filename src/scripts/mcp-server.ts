// MCP Server 入口（stdio 传输）。
//
// 用法（AI 客户端配置）：
//   npx tsx src/scripts/mcp-server.ts
//
// 环境变量：需要 MYSQL_HOST / MYSQL_PORT / MYSQL_USER / MYSQL_PASSWORD /
// MYSQL_DATABASE（可放 .env.local / .env，启动时自动加载）。
// MCP 是本地进程，权限等同于当前用户，无需额外鉴权。

async function main(): Promise<void> {
  const { loadEnvFiles } = await import('../lib/mcp/load-env');
  loadEnvFiles();
  // 动态 import：db/client 在模块加载时就要求 MYSQL_* 环境变量齐备（fail-fast），
  // 必须先把 env 灌进 process.env 再引入工具链。
  const { StdioServerTransport } = await import(
    '@modelcontextprotocol/sdk/server/stdio.js'
  );
  const { createMcpServer } = await import('../lib/mcp/server');

  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout 是 MCP 协议通道，日志一律走 stderr
  console.error('lottery-mcp-server running via stdio');
}

main().catch((e) => {
  console.error('lottery-mcp-server failed to start:', e);
  process.exit(1);
});
