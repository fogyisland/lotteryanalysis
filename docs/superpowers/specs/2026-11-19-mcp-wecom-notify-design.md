# MCP Server 与企业微信通知 — 设计

## 目标

1. **MCP Server**：把项目能力封装为 Model Context Protocol 服务（stdio 传输），
   供 AI 客户端（Claude Desktop / OpenCode 等）查询开奖数据、跑分析与预测、
   触发采集、发送企业微信通知。
2. **企业微信群通知**：群机器人 Webhook 通道，支持多群（最多 10 个频道）、
   按事件订阅扇出，覆盖：调度告警与采集结果、预测结果推送、最新开奖推送、
   后台手动测试；与既有通用 webhook 通道并存互不影响。

## 范围（不做什么）

- ❌ 不做企业微信应用消息（CorpID/AgentID/Secret）——仅群机器人。
- ❌ 不做 MCP 有状态会话（Streamable HTTP 采用无状态 JSON 模式，无 SSE 监听/断线续传）。
- ❌ 不做通知历史落库、重试队列（保持 fire-and-forget 契约）。
- ❌ 不改旧 webhook 的 payload 形状（既有消费方兼容）。
- ❌ 不做钉钉 / Slack / 邮件通道（dispatch 层留有扩展点）。

## 架构

```
采集 CLI (src/scripts/collect.ts)
  │  逐彩种统计 newCount / 最新开奖
  ▼
reportCollectResults (src/lib/notify/collect-report.ts)
  │  new_draw / zero_new_draws / job_failed / collect_done / predict(自动)
  ▼
fireWebhook (src/lib/scheduler/alerts.ts)          ← tick.ts / settings actions 同一入口
  ├──► 旧通用 webhook（POST 原始 AlertPayload JSON，enabled+webhookUrl 时）
  └──► dispatchWecom (src/lib/notify/dispatch.ts)
          │  按 settings['notify'].channels 过滤：enabled ∧ events∋event
          ▼
        sendWecom (src/lib/notify/wecom.ts)   POST {msgtype:'markdown', markdown:{content}}
          ▲
          │  message.ts：AlertPayload → 中文标题+正文（markdown）
          │
后台设置页 (WecomChannels.tsx) ── saveWecomChannelsAction / sendWecomChannelTestAction
MCP 工具 lottery_send_wecom_notification ── notifyManual（manual 事件或指定 channel_id）

MCP（stdio）：
src/scripts/mcp-server.ts（env 加载 → StdioServerTransport）
  └── src/lib/mcp/server.ts（McpServer + registerTool×8，zod 校验）
        └── src/lib/mcp/tools.ts（纯数据函数，复用 db/jobs/predict/notify 库）
```

## 数据 / 配置

- settings 表新增 key `notify`，值 `{"channels": WecomChannel[]}`，无 DDL 迁移：

```ts
interface WecomChannel {
  id: string;          // ^[a-zA-Z0-9_-]{1,64}$
  name: string;        // 1-64
  webhookUrl: string;  // ^https?://
  enabled: boolean;
  events: NotifyEvent[]; // 订阅事件，空数组=不收任何事件
}
type NotifyEvent =
  'schedule_failed' | 'watchdog' | 'job_failed' | 'zero_new_draws'
  | 'collect_done' | 'new_draw' | 'predict' | 'manual' | 'test';
```

- `AlertPayload` 增加可选 `title?/content?`（manual 覆盖用），`AlertEvent` 更名
  `NotifyEvent` 并扩充 `collect_done | new_draw | predict | manual`；
  类型迁至 `src/lib/notify/types.ts`，`scheduler/alerts.ts` 再导出兼容旧 import。
- 旧 `alerts` 配置键语义不变；`fireWebhook` 扩展为双通道出口。

## 行为约定

- 通知一律 fire-and-forget：任何失败仅 `console.error`，绝不影响采集/调度主流程。
- `zero_new_draws` 仅对**定时触发**（jobs.trigger_user_id IS NULL）的采集外发；
  手动重跑无新增不打扰。
- 自动预测推送以 `hasSubscribers('predict')` 短路，无订阅者不加载 tfjs、零成本。
- 企业微信 errcode≠0 视为失败（HTTP 200 也可能业务失败）；正文 1800 字符截断。
- 频道数量上限 10；事件白名单校验，坏配置解析回退默认（空频道）。

## MCP 工具（8 个）

`lottery_list_games` / `lottery_get_latest_draws` / `lottery_get_draw` /
`lottery_analyze_frequency` / `lottery_predict` / `lottery_trigger_collection` /
`lottery_get_jobs` / `lottery_send_wecom_notification`
（输入 zod `.strict` 语义校验；只读工具标注 readOnlyHint；彩种 code 校验失败给出可选值）。
预测核心从 `predictAction` 抽出为 `src/lib/predict/run-predict.ts:runPredict`，
Web action / 采集后推送 / MCP 三方复用，默认权重与 PredictForm 一致。

## MCP 传输与鉴权

- **Streamable HTTP（主）**：`app/api/mcp/route.ts`，与 Web 应用同端口；
  无状态 JSON 模式（每请求独立 server + transport，`after()` 后释放）；
  `Authorization: Bearer <MCP_TOKEN>` 鉴权，`MCP_TOKEN` 未配置时 503 拒绝服务
  （fail-closed，因端点含写操作）。GET 无 SSE 监听（405）。
- **stdio（备选）**：`src/scripts/mcp-server.ts`，本地子进程、零配置、无鉴权。
- `.mcp.json` 同时给出两种配置（http 为主，`lottery-stdio` 备选）。

## 测试矩阵

| 层 | 文件 | 覆盖 |
|---|---|---|
| wecom 发送端 | test/notify/wecom.test.ts | 消息体形状、errcode、HTTP 非 200、网络异常、截断 |
| 配置解析 | test/notify/dispatch.test.ts | 坏 JSON/非法频道回退、扇出过滤、失败隔离、hasSubscribers、notifyManual |
| 采集通知 | test/notify/collect-report.test.ts | 5 类事件触发条件、predict 订阅短路、前 3 组组合 |
| 后台 action | test/admin/wecom-actions.test.ts | 频道保存校验（7 例）、单频道测试、sendTestAlertAction 双通道 |
| MCP 工具 | test/mcp/tools.test.ts | 8 个工具的 DB 路径与报错文案（spawnCollect mock） |
| MCP 端到端 | test/mcp/server.test.ts | 真实子进程 stdio 握手、tools/list、tools/call |
| 回归 | test/admin/settings-page.test.ts | 设置页渲染含企业微信区块 |
