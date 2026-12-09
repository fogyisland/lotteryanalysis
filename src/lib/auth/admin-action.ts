import { getSession, destroySession, type SessionPayload } from './session';
import { getSessionEpoch } from './users';
import { pool } from '../db/client';
import { clientIp } from './client-ip';

export type AdminActionGuard =
  | { ok: false; error: 'no_session' | 'forbidden' }
  | { ok: true; session: SessionPayload; ip: string };

/**
 * 后台写操作的统一入口校验：会话存在 + 管理员角色 + 未被强制下线。
 * 同时返回请求 IP，供审计日志记录。
 *
 * 注意：这里直接调用 getSession（而不是 getActiveSession），让单元测试可以
 * spyOn(session, 'getSession') 覆盖登录态；epoch 校验在本函数内联完成。
 */
export async function requireAdminAction(): Promise<AdminActionGuard> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };
  if (session.role !== 'admin') return { ok: false, error: 'forbidden' };

  if (typeof session.epoch === 'number') {
    try {
      const current = await getSessionEpoch(pool, session.userId);
      if (current === null || current !== session.epoch) {
        try {
          await destroySession();
        } catch (error) {
          console.error('[admin-action] 清理失效会话失败：', error);
        }
        return { ok: false, error: 'no_session' };
      }
    } catch (error) {
      // 数据库抖动时 fail-open，避免把所有管理员踢下线
      console.error('[admin-action] session_epoch 校验失败，按有效会话继续：', error);
    }
  }

  return { ok: true, session, ip: await clientIp() };
}
