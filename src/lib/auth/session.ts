import type { SessionOptions } from 'iron-session';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';

export type UserRole = 'admin' | 'member';

export interface SessionPayload {
  userId: number;
  email: string;
  role: UserRole;
  createdAt: number;
  /** users.session_epoch 快照；管理员「强制下线」后不匹配即失效。历史会话无此字段。 */
  epoch?: number;
}

export const SESSION_COOKIE_NAME = 'lottery_session';
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 天
const MIN_SECRET_BYTES = 32;

export function sessionOptions(): SessionOptions {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < MIN_SECRET_BYTES) {
    throw new Error(
      `SESSION_SECRET must be ≥ ${MIN_SECRET_BYTES} bytes (got ${secret?.length ?? 0})`
    );
  }
  const isProd = process.env.NODE_ENV === 'production';
  return {
    password: secret,
    cookieName: SESSION_COOKIE_NAME,
    cookieOptions: {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      maxAge: SESSION_MAX_AGE_SECONDS,
    },
  };
}

/** 仅在 production 模式校验 secret；dev 模式不抛，方便本地开发。*/
export function validateSessionSecret(): void {
  if (process.env.NODE_ENV !== 'production') return;
  sessionOptions(); // 抛错即失败
}

export async function getSession(): Promise<SessionPayload | undefined> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  return session.userId ? session : undefined;
}

export async function requireSession(): Promise<SessionPayload> {
  const s = await getSession();
  if (!s) throw new Error('session_required');
  return s;
}

/**
 * 读取会话并校验「强制下线」版本号。
 *
 * 每次调用多一次 `SELECT session_epoch`，只用于页面布局与后台写操作这类
 * 低 QPS 场景；数据库异常时按有效会话继续（fail-open），避免 DB 抖动把
 * 所有人踢下线。历史会话没有 epoch 字段时直接放行。
 */
export async function getActiveSession(): Promise<SessionPayload | undefined> {
  const session = await getSession();
  if (!session) return undefined;
  if (typeof session.epoch !== 'number') return session;

  try {
    const { pool } = await import('../db/client');
    const { getSessionEpoch } = await import('./users');
    const current = await getSessionEpoch(pool, session.userId);
    if (current === null || current !== session.epoch) {
      await destroySession();
      return undefined;
    }
  } catch (error) {
    console.error('[session] session_epoch 校验失败，按有效会话继续：', error);
  }
  return session;
}

export async function createSession(
  payload: Omit<SessionPayload, 'createdAt'>,
): Promise<void> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  session.userId = payload.userId;
  session.email = payload.email;
  session.role = payload.role ?? 'member';
  session.epoch = payload.epoch ?? 0;
  session.createdAt = Date.now();
  await session.save();
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  session.destroy();
}