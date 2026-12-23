'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminAction } from '../../../../src/lib/auth/admin-action';
import { writeAudit } from '../../../../src/lib/audit';
import { ensureSchema, pool } from '../../../../src/lib/db/client';
import { EXPECTED_TABLES, type ExpectedTableName } from '../../../../src/lib/db/inspect';

export type DatabaseActionResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

const EXPECTED_TABLE_SET = new Set<string>(EXPECTED_TABLES);

/**
 * 幂等校验并补齐缺失的表、迁移列、索引与 schema_migrations 版本记录。
 */
export async function repairSchemaAction(): Promise<DatabaseActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  try {
    await ensureSchema();
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'db.schema.repair',
      targetType: 'database',
      targetId: 'schema',
      detail: '手动触发结构核验与补齐（ensureSchema）',
      ip: guard.ip,
    });
    revalidatePath('/admin/database');
    revalidatePath('/admin/system');
    return { ok: true, message: '数据库结构已校验并补齐至最新版本' };
  } catch (err) {
    console.error('[admin/database] 结构校验失败', err);
    return { ok: false, error: '结构校验失败，请查看服务端日志' };
  }
}

/**
 * 对白名单内的业务表执行 ANALYZE TABLE，刷新查询优化器统计信息。
 */
export async function analyzeTableAction(tableName: string): Promise<DatabaseActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  if (!EXPECTED_TABLE_SET.has(tableName)) {
    return { ok: false, error: 'invalid_table' };
  }

  try {
    const safeName = tableName as ExpectedTableName;
    await pool.query(`ANALYZE TABLE \`${safeName}\``);
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'db.table.analyze',
      targetType: 'table',
      targetId: safeName,
      detail: `ANALYZE TABLE ${safeName}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/database');
    return { ok: true, message: `已更新 ${safeName} 统计信息` };
  } catch (err) {
    console.error('[admin/database] 更新表统计失败', err);
    return { ok: false, error: '更新统计失败，请查看服务端日志' };
  }
}
