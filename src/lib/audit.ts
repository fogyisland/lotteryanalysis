import type { Db } from './db/client';

/** 审计动作 → 中文标签（页面筛选与表格共用）。 */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'user.create': '新建用户',
  'user.role': '修改角色',
  'user.delete': '删除用户',
  'user.reset_password': '重置密码',
  'user.force_logout': '强制下线',
  'mcp.token.create': '生成 MCP 令牌',
  'mcp.token.revoke': '吊销 MCP 令牌',
  'draw.update': '编辑开奖',
  'draw.delete': '删除开奖',
  'draw.batch_delete': '批量删除开奖',
  'jobs.cleanup': '清理任务记录',
  'backup.import': '导入备份',
  'backup.export': '导出备份',
  'settings.save': '保存设置',
  'logs.cleanup': '清理日志',
  'model.train': '启动模型训练',
  'model.train.cancel': '取消模型训练',
  'model.train_queue.start': '启动顺序训练',
  'model.train_queue.cancel': '停止顺序训练',
  'model.export': '导出模型',
  'model.import': '导入模型',
  'collect_plan_run': '采集计划刷新',
  'train_plan_run': '训练计划执行',
  'db.schema.repair': '校验并补齐数据库结构',
  'db.table.analyze': '更新数据表统计信息',
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

export interface AuditInput {
  actorId: number | null;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  detail?: string | null;
  ip?: string | null;
}

/**
 * 写入审计日志。审计失败绝不影响业务动作本身（只记录到 stderr），
 * 因为它属于旁路记录而不是事务的一部分。
 */
export async function writeAudit(db: Db, input: AuditInput): Promise<void> {
  try {
    await db.query(
      `INSERT INTO audit_log (actor_id, actor_email, action, target_type, target_id, detail, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.actorId,
        input.actorEmail,
        input.action,
        input.targetType,
        input.targetId ?? null,
        input.detail ?? null,
        input.ip ?? null,
      ],
    );
  } catch (error) {
    console.error('[audit] 写入审计日志失败：', error);
  }
}

export interface AuditRow {
  id: number;
  actor_id: number | null;
  actor_email: string;
  action: string;
  target_type: string;
  target_id: string | null;
  detail: string | null;
  ip: string | null;
  created_at: string;
}

export interface AuditQuery {
  action?: string;
  actorEmail?: string;
  limit?: number;
  offset?: number;
}

function buildWhere(query: AuditQuery): { sql: string; args: Array<string | number> } {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (query.action) {
    where.push('action = ?');
    args.push(query.action);
  }
  if (query.actorEmail) {
    where.push('actor_email LIKE ?');
    args.push(`%${query.actorEmail}%`);
  }
  return {
    sql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
    args,
  };
}

export async function listAudit(db: Db, query: AuditQuery = {}): Promise<AuditRow[]> {
  const where = buildWhere(query);
  const limit = Math.max(1, Math.min(query.limit ?? 50, 200));
  const offset = Math.max(0, query.offset ?? 0);
  const [rows] = await db.query(
    `SELECT id, actor_id, actor_email, action, target_type, target_id, detail, ip, created_at
       FROM audit_log
       ${where.sql}
      ORDER BY id DESC
      LIMIT ? OFFSET ?`,
    [...where.args, limit, offset],
  );
  return rows as AuditRow[];
}

export async function countAudit(db: Db, query: AuditQuery = {}): Promise<number> {
  const where = buildWhere(query);
  const [rows] = await db.query(
    `SELECT count(*) AS n FROM audit_log ${where.sql}`,
    where.args,
  );
  return Number((rows as Array<{ n: number | string }>)[0]?.n ?? 0);
}
