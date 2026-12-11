# MCP Server 使用说明

本项目内置 **lottery-mcp-server**（Model Context Protocol），把开奖数据查询、频次分析、
预测引擎、采集任务、企业微信通知封装为 8 个 `lottery_*` 工具，供 Claude Desktop /
Claude Code / OpenCode / Cursor 等 AI 客户端连接使用。

提供两种传输方式：

| 传输 | 端点 | 鉴权 | 适用 |
|---|---|---|---|
| **Streamable HTTP（推荐）** | `POST http://<host>:6660/api/mcp` | `Authorization: Bearer <你的令牌>` | 远程/URL 型客户端，随 Web 应用一起部署 |
| stdio（备选） | `npm run mcp`（子进程） | 无（本地进程） | 本地客户端、零配置调试 |

## 方式一：Streamable HTTP（推荐）

HTTP 端点是 Next.js 应用内的一个 Route Handler（`app/api/mcp/route.ts`），
与 Web 服务同端口（默认 6660）同进程，`npm run dev` / `npm start` 启动后即在线。

### 1. 取一个令牌

令牌**按人发放**，存在数据库里（`mcp_tokens` 表），不在环境变量里：

1. 登录平台 → **个人空间 → MCP 令牌**
2. 填个名字（便于辨认，比如「Claude Code」），选级别与有效期 → 生成
3. **明文只显示这一次**，立刻复制走（服务端只存 sha256 摘要，无法找回）

| 令牌级别 | 谁能有 | 能调的工具 |
|---|---|---|
| **查询级** | 所有账号 | 5 个只读工具：查开奖、频次、预测 |
| **管理级** | 只有 admin 角色（自助申请即生效） | 全部 8 个：额外含触发采集、查任务、发企微 |

有效期默认 **90 天**，可自选（1–365 天），随时可在页面上吊销。
管理员被降级为普通成员后，他的管理级令牌**立即**失去管理权限。

### 2. 客户端配置

把令牌放进客户端。项目根目录 `.mcp.json` 已配好，用环境变量 `${LOTTERY_MCP_TOKEN}`
占位（客户端本地环境变量，值 = 你刚生成的令牌）：

```bash
# 客户端所在的 shell（或系统环境变量）
export LOTTERY_MCP_TOKEN='你刚生成的令牌'
```

```json
{
  "mcpServers": {
    "lottery": {
      "type": "http",
      "url": "http://localhost:6660/api/mcp",
      "headers": { "Authorization": "Bearer ${LOTTERY_MCP_TOKEN}" }
    }
  }
}
```

Claude Desktop（`claude_desktop_config.json`）/ 远程客户端示例（直接写死令牌）：

```json
{
  "mcpServers": {
    "lottery": {
      "type": "http",
      "url": "https://your-domain.example/api/mcp",
      "headers": { "Authorization": "Bearer <你生成的令牌>" }
    }
  }
}
```

> 两个级别可以同时挂在不同客户端上：查询客户端用查询令牌，管理客户端用管理令牌。

协议细节：Streamable HTTP、无状态 JSON 模式（每次请求独立、无需会话管理）、
`GET` 不提供 SSE 监听（返回 405，属正常）。可用 curl 直接验证：

```bash
curl -s http://localhost:6660/api/mcp \
  -H "Authorization: Bearer $LOTTERY_MCP_TOKEN" \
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

## 令牌分级：查询级 vs 管理级

令牌按人发放，级别由**用户的角色**决定（`src/lib/mcp/tokens.ts` / `scopes.ts`）：

| 级别 | 谁能有 | 能调的工具 | 用途 |
|---|---|---|---|
| **查询级** | 所有账号（自助生成） | 5 个只读工具 | 个人使用 / 追踪号码：查开奖、频次、预测 |
| **管理级** | 只有 admin 角色（自助申请即生效） | 全部 8 个 | 运维：额外含触发采集、查采集任务、发企微 |

为什么分开：端点能触发采集、能往外部通道推消息 —— 这些是**服务器管理动作**，
和「查号码」不是一回事。分级别后，查询令牌泄露也只泄露读权限。

行为细节：

- **查询令牌的 `tools/list` 只列 5 个只读工具** —— 管理工具在它眼里根本不存在。
- 查询令牌硬调管理工具 → **403**，并说明「这是管理级工具，请用管理令牌」
  （而不是 SDK 默认的 Unknown tool —— 那个报错没有指向性）。
- 管理令牌可以调全部工具。
- 令牌不存在 / 已吊销 / 已过期 / 角色不符 → **401**。
- 数据库查不动 → **503**（fail-closed，宁可拒绝服务也不放行）。
- **stdio 模式是本机进程，权限等同当前用户**，给的是管理级（全部 8 个工具）。
  要按令牌分级请走 HTTP 端点。

## 工具一览

| 工具 | 级别 | 说明 | 是否只读 |
|---|---|---|---|
| `lottery_list_games` | 查询 | 列出彩种（code / 名称 / 期数 / 最新开奖日期） | ✅ |
| `lottery_get_latest_draws` | 查询 | 最近 N 期开奖（game_code, limit≤50, shard=current/legacy/all） | ✅ |
| `lottery_get_draw` | 查询 | 指定期详情（含奖级、中奖地区） | ✅ |
| `lottery_analyze_frequency` | 查询 | 最近 N 期主号码频次（热号 / 冷号） | ✅ |
| `lottery_predict` | 查询 | 跑预测引擎出推荐组合（数据不足 10 期会报错） | ✅ |
| `lottery_trigger_collection` | 管理 | 触发开奖数据采集（后台异步，返回任务句柄） | ❌ |
| `lottery_get_jobs` | 管理 | 最近采集任务状态 | ✅ |
| `lottery_send_wecom_notification` | 管理 | 向企业微信群机器人推送自定义通知 | ❌ |

### 数据分片（shard）

大乐透 2014-01-01 之前的公开历史数据已知有系统性号码偏差，被隔离成
**历史遗留分片**：保留备查，但**不参与**频次统计、随机性检验与模型训练。
`lottery_get_latest_draws` 默认只返回现行分片（`shard=current`），
需要查旧历史时显式传 `shard=legacy`；`all` 表示不分片。
每条返回记录带 `shard` 字段（`current` / `legacy`），便于调用方自行标注。

典型问法：

- 「双色球最近 10 期开奖号码是什么？」→ `lottery_get_latest_draws`（查询令牌即可）
- 「大乐透 2013 年的旧开奖记录还有吗？」→ `lottery_get_latest_draws` + `shard=legacy`
- 「统计大乐透最近 200 期的热号冷号」→ `lottery_analyze_frequency`（查询令牌即可；
  该工具固定只统计现行分片）
- 「帮我预测一注快乐 8」→ `lottery_predict`（查询令牌即可）
- 「采集一下全部彩种的最新开奖」→ `lottery_trigger_collection` + `lottery_get_jobs`（**管理令牌**）
- 「往告警群推一条消息：今晚停机维护」→ `lottery_send_wecom_notification`（**管理令牌**）

## 实现位置

- `src/lib/mcp/tools.ts` —— 工具实现（纯数据函数，单测见 `test/mcp/tools.test.ts`）
- `src/lib/mcp/tokens.ts` —— 令牌数据层（生成 / 吊销 / 校验 / 过期）
- `src/lib/mcp/scopes.ts` —— 工具归属（查询级 / 管理级）
- `src/lib/mcp/server.ts` —— McpServer 注册（zod 输入校验 + 只读/写注解 + 按级别裁剪工具）
- `app/api/mcp/route.ts` —— Streamable HTTP 端点（Bearer 分级鉴权、无状态 JSON）
- `app/app/mcp/` —— 个人空间「MCP 令牌」页（生成 / 吊销自己的令牌）
- `app/admin/(authed)/mcp/` —— 后台「MCP 令牌」页（看全部、吊销任何人的）
- `src/scripts/mcp-server.ts` —— stdio 启动入口（管理级）
- `src/lib/mcp/load-env.ts` —— 独立进程的 env 文件加载
- `test/mcp/tokens.test.ts` —— 令牌数据层测试
- `test/mcp/http-route.test.ts` —— HTTP 端点鉴权 + JSON-RPC 测试
- `test/mcp/server.test.ts` —— stdio 端到端冒烟（真实子进程 JSON-RPC 握手）

## 注意事项

- 预测仅供娱乐参考：彩票开奖完全随机，请理性购彩。
- `lottery_trigger_collection` 与调度任务共用「一种彩种同时只跑一个任务」的限制，
  已在跑的彩种会出现在返回值 `skipped` 里。
- 新增工具时在 `tools.ts` 加实现、在 `server.ts` 注册（保持 `lottery_` 前缀与注解齐全），
  并在 `test/mcp/tools.test.ts` 补测试；**新工具还要在 `scopes.ts` 里定级**，
  否则查询令牌的客户端会看到它。
- **红线：用户创建 / 角色变更 / 删除账号 / 密码重置不做成 MCP 工具。**
  账号管理只在网页后台做（会话鉴权 + 管理员角色 + 审计日志）。管理级令牌只覆盖
  采集与通知这类运维动作 —— 一旦令牌能改账号体系，「令牌泄露」就等于「账号沦陷」，
  一个令牌能把自己提成 admin。
- 令牌明文只在生成时显示一次，服务端只存摘要 —— 丢了就吊销重发，别试图找回。
- **重置密码会连带吊销该用户的全部 MCP 令牌**（凭据泄露的应急处置要断掉所有
  凭据）；「强制下线」只踢网页会话，不动 MCP 令牌。
- 如需公网访问，建议在反向代理层加 IP 白名单与 TLS。
