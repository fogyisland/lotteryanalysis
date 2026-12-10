// MCP 工具分级。
//
//   query  —— 查询级：普通用户自助生成令牌即可调用。查彩种、查开奖、频次、预测。
//   manage —— 管理级：只有 admin 角色能生成令牌。额外含触发采集、查采集任务、
//             发企业微信通知 —— 这些是**服务器管理动作**。
//
// 为什么分开：MCP 端点能被任何拿到令牌的人调用，而「触发采集」「推企微」
// 会动到服务器状态与外部通道。把它们交给同一个令牌，等于把管理面暴露给
// 只想查号码的客户端。分级别后，查询令牌泄露也只泄露读权限。
//
// 令牌本身按人发放（见 tokens.ts）：级别由**用户的角色**决定 ——
// 普通成员最高只能拿 query，admin 才能拿 manage。

export type McpScope = 'query' | 'manage';

/** 查询级工具：查询与追踪号码（只读）。 */
export const QUERY_TOOLS = [
  'lottery_list_games',
  'lottery_get_latest_draws',
  'lottery_get_draw',
  'lottery_analyze_frequency',
  'lottery_predict',
] as const;

/**
 * 管理级工具：服务器管理动作（写）。
 *
 * **加新工具前的红线**：用户创建 / 角色变更 / 删除账号 / 密码重置
 * **不做成 MCP 工具**。账号管理只在网页后台做（会话鉴权 + 管理员角色 +
 * 审计日志），不进 MCP 面 —— 否则「管理级令牌泄露」就等于「账号沦陷」，
 * 一个令牌能把自己提成 admin。管理级只覆盖采集与通知这类运维动作。
 */
export const MANAGE_TOOLS = [
  'lottery_trigger_collection',
  'lottery_get_jobs',
  'lottery_send_wecom_notification',
] as const;

/** 工具属于哪一级；未知工具返回 null。 */
export function toolScope(name: string): McpScope | null {
  if ((QUERY_TOOLS as readonly string[]).includes(name)) return 'query';
  if ((MANAGE_TOOLS as readonly string[]).includes(name)) return 'manage';
  return null;
}

/** 令牌级别的中文说明（错误提示与文档共用）。 */
export const SCOPE_LABEL: Record<McpScope, string> = {
  query: '查询级（只读：查数据、频次、预测）',
  manage: '管理级（含触发采集、查任务、发企微）',
};
