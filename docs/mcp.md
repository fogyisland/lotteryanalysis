# MCP Server 使用说明

本项目内置 **lottery-mcp-server**（Model Context Protocol），把开奖数据查询、频次分析、
预测引擎、采集任务、企业微信通知封装为 8 个 `lottery_*` 工具，供 Claude Desktop /
Claude Code / OpenCode / Cursor 等 AI 客户端连接使用。

提供两种传输方式：

| 传输 | 端点 | 鉴权 | 适用 |
|---|---|---|---|
| **Streamable HTTP（推荐）** | `POST http://<host>:6660/api/mcp` | `Authorization: Bearer <MCP_TOKEN>` | 远程/URL 型客户端，随 Web 应用一起部署 |
| stdio（备选） | `npm run mcp`（子进程） | 无（本地进程） | 本地客户端、零配置调试 |

## 方式一：Streamable HTTP（推荐）

HTTP 端点是 Next.js 应用内的一个 Route Handler（`app/api/mcp/route.ts`），
与 Web 服务同端口（默认 6660）同进程，`npm run dev` / `npm start` 启动后即在线。

### 1. 配置 token

```bash
# .env.local
MCP_TOKEN=<openssl rand -base64 32 的输出>
```

**未配置 `MCP_TOKEN` 时端点返回 503 拒绝服务（fail-closed）**——该端点可触发采集、
推送企业微信通知等写操作，绝不默认开放。

### 2. 客户端配置

项目根目录 `.mcp.json` 已配好（Claude Code / OpenCode 在本项目内自动识别，
`${MCP_TOKEN}` 从环境变量展开）：

```json
{
  "mcpServers": {
    "lottery": {
      "type": "http",
      "url": "http://localhost:6660/api/mcp",
      "headers": { "Authorization": "Bearer ${MCP_TOKEN}" }
    }
  }
}
```

Claude Desktop（`claude_desktop_config.json`）/ 远程客户端示例：

```json
{
  "mcpServers": {
    "lottery": {
      "type": "http",
      "url": "https://your-domain.example/api/mcp",
      "headers": { "Authorization": "Bearer <你的 MCP_TOKEN>" }
    }
  }
}
```

协议细节：Streamable HTTP、无状态 JSON 模式（每次请求独立、无需会话管理）、
`GET` 不提供 SSE 监听（返回 405，属正常）。可用 curl 直接验证：

```bash
curl -s http://localhost:6660/api/mcp \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## 方式二：stdio（备选）

```bash
npm run mcp          # 等价于 npx tsx src/scripts/mcp-server.ts
```

- 需要 `MYSQL_HOST / MYSQL_PORT / MYSQL_USER / MYSQL_PASSWORD / MYSQL_DATABASE`
  环境变量（会自动加载项目根目录的 `.env.local` / `.env`）。
- 由 AI 客户端作为子进程拉起，stdout 是协议通道，日志走 stderr。
- 权限等同当前用户，无需额外鉴权；仅限本机使用。

`.mcp.json` 中的 `lottery-stdio` 条目即为此方式。

## 工具一览

| 工具 | 说明 | 是否只读 |
|---|---|---|
| `lottery_list_games` | 列出彩种（code / 名称 / 期数 / 最新开奖日期） | ✅ |
| `lottery_get_latest_draws` | 最近 N 期开奖（game_code, limit≤50） | ✅ |
| `lottery_get_draw` | 指定期详情（含奖级、中奖地区） | ✅ |
| `lottery_analyze_frequency` | 最近 N 期主号码频次（热号 / 冷号） | ✅ |
| `lottery_predict` | 跑预测引擎出推荐组合（数据不足 10 期会报错） | ✅ |
| `lottery_trigger_collection` | 触发开奖数据采集（后台异步，返回任务句柄） | ❌ |
| `lottery_get_jobs` | 最近采集任务状态 | ✅ |
| `lottery_send_wecom_notification` | 向企业微信群机器人推送自定义通知 | ❌ |

典型问法：

- 「双色球最近 10 期开奖号码是什么？」→ `lottery_get_latest_draws`
- 「统计大乐透最近 200 期的热号冷号」→ `lottery_analyze_frequency`
- 「帮我预测一注快乐 8」→ `lottery_predict`
- 「采集一下全部彩种的最新开奖」→ `lottery_trigger_collection` + `lottery_get_jobs`
- 「往告警群推一条消息：今晚停机维护」→ `lottery_send_wecom_notification`

## 实现位置

- `src/lib/mcp/tools.ts` —— 工具实现（纯数据函数，单测见 `test/mcp/tools.test.ts`）
- `src/lib/mcp/server.ts` —— McpServer 注册（zod 输入校验 + 只读/写注解）
- `app/api/mcp/route.ts` —— Streamable HTTP 端点（Bearer 鉴权、无状态 JSON）
- `src/scripts/mcp-server.ts` —— stdio 启动入口
- `src/lib/mcp/load-env.ts` —— 独立进程的 env 文件加载
- `test/mcp/http-route.test.ts` —— HTTP 端点鉴权 + JSON-RPC 测试
- `test/mcp/server.test.ts` —— stdio 端到端冒烟（真实子进程 JSON-RPC 握手）

## 注意事项

- 预测仅供娱乐参考：彩票开奖完全随机，请理性购彩。
- `lottery_trigger_collection` 与调度任务共用「一种彩种同时只跑一个任务」的限制，
  已在跑的彩种会出现在返回值 `skipped` 里。
- 新增工具时在 `tools.ts` 加实现、在 `server.ts` 注册（保持 `lottery_` 前缀与注解齐全），
  并在 `test/mcp/tools.test.ts` 补测试。
- 生产部署在 nginx 反代后时，`/api/mcp` 无需额外配置即可转发；如需公网访问，
  请务必设置强 `MCP_TOKEN` 并考虑在 nginx 层加 IP 白名单。
