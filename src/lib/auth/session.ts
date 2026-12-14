import type { IronSession, SessionOptions } from 'iron-session';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { randomBytes } from 'node:crypto';
import { updateEnvFile, readEnvFile } from '../db/setup-config';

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

/**
 * 已知的占位密钥 —— **必须当成无效**。
 *
 * 为什么：`.env.example` 里曾经写着 `SESSION_SECRET=replace-me-with-openssl-rand-base64-48`，
 * 那个串长 40 字节 ≥ 32，**长度校验会放行它** —— 于是站点就用一把**全网公开
 * 的密钥**在跑：任何人按同样的算法签一个 lottery_session cookie 就能直接
 * 拿到管理员权限。而 install-systemd.sh 会**自动**把 .env.example 复制成正式
 * 配置，运维只改 MYSQL_* 而漏掉这一行的概率很高。
 *
 * 所以：不只是「长度够」，还必须**不是已知的占位值**。
 */
const PLACEHOLDER_SECRETS = new Set([
  'replace-me-with-openssl-rand-base64-48',
  'change-me',
  'replace-me',
]);

/** 这个值能不能当会话密钥用。 */
export function isUsableSessionSecret(secret: string | undefined | null): boolean {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_BYTES) return false;
  return !PLACEHOLDER_SECRETS.has(secret);
}

export function sessionOptions(): SessionOptions {
  const secret = process.env.SESSION_SECRET;
  if (!isUsableSessionSecret(secret)) {
    throw new Error(
      `SESSION_SECRET must be ≥ ${MIN_SECRET_BYTES} bytes and not a placeholder`
      + ` (got ${secret?.length ?? 0})`,
    );
  }
  // isUsableSessionSecret 已经保证了 secret 是非空字符串（这里再断言一次，
  // 让类型收窄 —— 不然 secret 仍然是 string | undefined）。
  const password = secret as string;
  const isProd = process.env.NODE_ENV === 'production';
  return {
    password,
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
 * 当前进程里有没有可用的会话密钥（够长、且不是占位值）。
 *
 * 用它做「要不要生成一个」的判断 —— 避免每次渲染都去构造 sessionOptions() 抛错。
 */
export function hasSessionSecret(): boolean {
  return isUsableSessionSecret(process.env.SESSION_SECRET);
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
 * **先看配置文件再决定要不要生成**：standalone 运行时进程环境里没有密钥，
 * 但文件里可能有 —— 那时应该**采纳文件里那把**（它才是权威），
 * 而不是生成一把新的把文件覆盖掉（那会让所有已签发的 cookie 全部失效，
 * 而且每次打开 /setup 都会换一把）。
 *
 * 返回值：null = 已经有可用密钥（什么都没动）；字符串 = 新生成的密钥。
 */
export function ensureSessionSecret(): string | null {
  // ① 进程环境里已有可用密钥 → 什么都不做。
  //
  // 优先级：**进程环境 > 文件**（与 db/config.ts 的约定一致）。
  //
  // 为什么不能反过来（文件优先）：容器/k8s 注入的环境变量、systemd 的
  // EnvironmentFile、手工 export —— 这些都是运维**显式**给的，
  // 优先级最高。反过来（文件优先）会在两边不一致时**覆盖掉**环境里那把，
  // 于是所有已签发的 cookie 立刻失效（多副本部署则各认各的密钥）。
  if (hasSessionSecret()) return null;

  // ② 文件里有可用密钥（standalone 下进程环境里没有）→ 采纳它。
  //
  // 必须采纳而不是重新生成：文件里那把才是权威（进程重启后读的还是它）。
  // 重新生成会把所有已签发的 cookie 全部失效，而且每次打开 /setup 都会换一把。
  const fromFile = readEnvFile().SESSION_SECRET;
  if (isUsableSessionSecret(fromFile)) {
    process.env.SESSION_SECRET = fromFile;
    return null;
  }

  // ③ 都没有 → 生成一把，写进配置文件 + 当前进程。
  const secret = generateSessionSecret();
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
 * 低 QPS 场景。
 *
 * ⚠ 校验做不了（数据库不可用）时**按「未登录」处理**（fail-closed）：
 * 早先是 fail-open（「按有效会话继续」），于是「强制下线」只要撞上一次数据库
 * 抖动就被静默绕过 —— 而制造抖动是最容易的攻击动作（打满连接数、等一次
 * 故障窗口）。这里不销毁 cookie：数据库恢复后同一个 cookie 继续可用，
 * 用户不会被无谓地永久踢下线，只是本次请求按未登录处理。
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
    console.error('[session] session_epoch 校验失败 → 按未登录处理（fail-closed）：', error);
    return undefined;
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