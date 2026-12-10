// MCP 令牌分级。
//
// 两类令牌，两类工具：
//
//   个人令牌（MCP_TOKEN）—— 只读：查询彩种、查开奖号码、频次分析、生成预测。
//                            面向「个人使用 / 追踪号码」的 AI 客户端。
//   管理令牌（MCP_ADMIN_TOKEN）—— 全部工具：额外包含触发采集、查采集任务、
//                            发企业微信通知 —— 这些是**服务器管理动作**。
//
// 为什么分开：MCP 端点能被任何拿到令牌的人调用，而「触发采集」「推企微」
// 会动到服务器状态与外部通道。把它们交给同一个令牌，等于把管理面暴露给
// 只想查号码的客户端。分令牌后，个人令牌泄露也只泄露读权限。
//
// 两个令牌都没配 → 端点 fail-closed（503），绝不默认开放。

export type McpScope = 'personal' | 'admin';

/** 个人级工具：查询与追踪号码（只读）。 */
export const PERSONAL_TOOLS = [
  'lottery_list_games',
  'lottery_get_latest_draws',
  'lottery_get_draw',
  'lottery_analyze_frequency',
  'lottery_predict',
] as const;

/** 管理级工具：服务器管理动作（写）。 */
export const ADMIN_TOOLS = [
  'lottery_trigger_collection',
  'lottery_get_jobs',
  'lottery_send_wecom_notification',
] as const;

/** 工具属于哪一级；未知工具返回 null。 */
export function toolScope(name: string): McpScope | null {
  if ((PERSONAL_TOOLS as readonly string[]).includes(name)) return 'personal';
  if ((ADMIN_TOOLS as readonly string[]).includes(name)) return 'admin';
  return null;
}

/**
 * 从 Authorization 头解析出令牌级别。
 *
 * - 命中 MCP_ADMIN_TOKEN → admin（可调全部工具）
 * - 命中 MCP_TOKEN → personal（只能调只读工具）
 * - 都没配 → null（端点应当 503）
 * - 都不匹配 → null（端点应当 401）
 */
export function resolveMcpScope(authorization: string | null): McpScope | null {
  const header = (authorization ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;

  const admin = process.env.MCP_ADMIN_TOKEN;
  if (admin && token === admin) return 'admin';
  const personal = process.env.MCP_TOKEN;
  if (personal && token === personal) return 'personal';
  return null;
}

/** 两个令牌是否都没配（端点应 fail-closed）。 */
export function mcpTokensUnconfigured(): boolean {
  return !process.env.MCP_TOKEN && !process.env.MCP_ADMIN_TOKEN;
}

/** 令牌级别的中文说明（错误提示与文档共用）。 */
export const SCOPE_LABEL: Record<McpScope, string> = {
  personal: '个人令牌（只读：查询与追踪号码）',
  admin: '管理令牌（全部工具，含服务器管理动作）',
};
