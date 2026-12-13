// MCP Server 入口（stdio 传输）。
//
// 用法（AI 客户端配置）：
//   npx tsx src/scripts/mcp-server.ts
//
// 环境变量：需要 MYSQL_HOST / MYSQL_PORT / MYSQL_USER / MYSQL_PASSWORD /
// MYSQL_DATABASE（可放 .env.local / .env，启动时自动加载）。
// MCP 是本地进程，权限等同于当前用户，无需额外鉴权 —— 因此这里给的是
// **管理级**（全部 8 个工具，含触发采集与企微推送）。要按令牌分级，
// 请用 HTTP 端点（/api/mcp），那边按用户发放的令牌区分查询级 / 管理级。

async function main(): Promise<void> {
  const { loadEnvFiles } = await import('../lib/mcp/load-env');
  loadEnvFiles();
  // 动态 import：db/client 在模块加载时就要求 MYSQL_* 环境变量齐备（fail-fast），
  // 必须先把 env 灌进 process.env 再引入工具链。
  const { StdioServerTransport } = await import(
    '@modelcontextprotocol/sdk/server/stdio.js'
  );
  const { createMcpServer } = await import('../lib/mcp/server');

  // 代理设置：和采集脚本一样，从数据库里读（stdio 进程不经过 Next 的启动钩子，
  // 不读的话「企业微信通知走代理」这一项永远不生效 —— 用户在后台勾了也没用）。
  try {
    const { getProxyConfig } = await import('../lib/settings');
    const { setFetchProxy, setProxyScopes } = await import('../lib/http');
    const { pool } = await import('../lib/db/client');
    const cfg = await getProxyConfig(pool);
    setFetchProxy(cfg.url);
    setProxyScopes(cfg.scopes);
    if (cfg.url) console.error(`[mcp] 代理：${cfg.url.replace(/:\/\/[^@]*@/, '://***@')}`);
  } catch (error) {
    // 读不到代理设置不该让 MCP 起不来（直连也能用）
    console.error('[mcp] 读取代理设置失败（按直连处理）：', error);
  }

  const server = createMcpServer('manage');
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout 是 MCP 协议通道，日志一律走 stderr
  console.error('lottery-mcp-server running via stdio');
}

main().catch((e) => {
  console.error('lottery-mcp-server failed to start:', e);
  process.exit(1);
});
