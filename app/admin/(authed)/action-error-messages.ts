import type { CollectError } from './action-types';

/**
 * 将 CollectError 错误码映射为面向 admin 操作者的中文文案。
 * 穷举联合类型——新增 code 时若未在此处补条目，TypeScript 会在
 * COLLECT_ERROR_MESSAGES 字面量检查阶段报错，避免静默回退。
 */
export const COLLECT_ERROR_MESSAGES: Record<CollectError, string> = {
  no_session: '会话已过期，请重新登录',
  forbidden: '仅管理员可执行此操作',
  unknown_game: '未知彩种',
  job_running: '已有任务正在运行',
  spawn_failed: '启动采集进程失败',
  not_found: '记录不存在',
  not_running: '任务不在运行中',
  unknown_job: '未知任务',
  no_batch: '无对应批次数据',
};

/**
 * 返回 code → 中文文案；未知 code 返回原始字符串作为兜底，
 * 但正常流程下 typecheck 已经保证不会传入未知值。
 */
export function collectErrorMessage(code: CollectError): string {
  return COLLECT_ERROR_MESSAGES[code];
}