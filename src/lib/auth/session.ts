import type { IronSession, SessionOptions } from 'iron-session';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { randomBytes } from 'node:crypto';
import { updateEnvFile } from '../db/setup-config';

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

/**
 * 当前进程里有没有可用的会话密钥（够长）。
 *
 * 用它做「要不要生成一个」的判断 —— 避免每次渲染都去构造 sessionOptions() 抛错。
 */
export function hasSessionSecret(): boolean {
  const secret = process.env.SESSION_SECRET;
  return typeof secret === 'string' && secret.length >= MIN_SECRET_BYTES;
}

/** 生成一个够长的会话密钥（48 字节 → 64 字符 base64）。 */
export function generateSessionSecret(): string {
  return randomBytes(48).toString('base64');
}

/**
 * 确保有可用的会话密钥：没有就生成一个、落盘、**并让当前进程立刻生效**。
 *
 * 为什么需要它（实测踩到的）：
 * SESSION_SECRET 缺失时 `sessionOptions()` 会抛 → `getSession()` / `createSession()`
 * 全挂 → **`/admin/login` 直接 500**，而且**初始化向导第 ② 页（建管理员账号）
 * 也失败** —— 整个部署流程被卡在「数据库配好了但管理员建不出来」。
 *
 * 为什么不能只靠「写进 .env」：Next **只在启动时读一次 .env**，
 * 向导运行时写进去的密钥，当前进程并不认。所以这里同时做两件事：
 *   · 落盘（重启后仍然有效，session 不会因为重启全失效）
 *   · 写 process.env（当前进程立刻可用，向导能继续往下走）
 *
 * 返回值：null = 已经有可用密钥（什么都没动）；字符串 = 新生成的密钥。
 */
export function ensureSessionSecret(): string | null {
  if (hasSessionSecret()) return null;
  const secret = generateSessionSecret();
  // 先让当前进程可用 —— 落盘失败也不能卡住向导（只是重启后会换一把新钥匙）。
  process.env.SESSION_SECRET = secret;
  try {
    updateEnvFile({ SESSION_SECRET: secret });
  } catch (error) {
    // 写不进配置文件（目录只读等）：当前进程仍然能用，但重启后会变。
    console.error(
      '[session] 无法把 SESSION_SECRET 写入配置文件（重启后会失效）：',
      error instanceof Error ? error.message : String(error),
    );
  }
  return secret;
}

/**
 * 把 iron-session 的会话对象收口成必填的 SessionPayload。
 *
 * iron-session 9 起，`IronSession<T>` 会把 T 的所有字段变成可选
 * （`userId?: number`）—— 直接把它当 SessionPayload 用会得到
 * 「number | undefined 不能赋给 number」的类型错误。
 * 这里统一在这里补齐默认值，业务代码拿到的永远是必填结构。
 *
 * 老 cookie 里没有 role 字段的按 member 处理（与历史行为一致）。
 */
export function toSessionPayload(
  session: IronSession<SessionPayload>,
): SessionPayload | undefined {
  if (!session.userId) return undefined;
  return {
    userId: session.userId,
    email: session.email ?? '',
    role: session.role ?? 'member',
    createdAt: session.createdAt ?? 0,
    epoch: session.epoch,
  };
}

export async function getSession(): Promise<SessionPayload | undefined> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  return toSessionPayload(session);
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