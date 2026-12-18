'use server';

import { redirect } from 'next/navigation';
import { pool } from '../../../src/lib/db/client';
import { registerUser, signInUser } from '../../../src/lib/auth/users';
import { createSession } from '../../../src/lib/auth/session';
import { checkRate, checkRegisterRate, recordFailure, recordRegister, resetRate } from '../../../src/lib/auth/rate-limit';
import { isSetupCompletedInEnvFile } from '../../../src/lib/db/setup-config';
import { recordLoginAttempt } from '../../../src/lib/auth/login-attempts';
import { clientIp } from '../../../src/lib/auth/client-ip';
import {
  BadCredentialsError, PasswordTooShortError, InvalidEmailError, EmailTakenError,
} from '../../../src/lib/auth/errors';

const LOGIN_DELAY_MS = 500;

export interface ActionResult {
  ok: boolean;
  error?: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 仅允许站内相对路径回跳，防止开放重定向；按角色限制可回跳的目标区域。 */
function resolvePostLoginTarget(rawNext: unknown, role: 'admin' | 'member'): string {
  const defaultTarget = role === 'admin' ? '/admin' : '/app';
  if (typeof rawNext !== 'string') return defaultTarget;
  const trimmed = rawNext.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return defaultTarget;
  }
  if (trimmed === '/admin/login' || trimmed === '/admin/logout') {
    return defaultTarget;
  }
  if (role !== 'admin' && (trimmed === '/admin' || trimmed.startsWith('/admin/'))) {
    return '/app';
  }
  return trimmed;
}

export async function registerAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const ip = await clientIp();

  // 初始化没走完时，唯一的账号创建入口是向导第 ② 页。
  //
  // 为什么：`registerUser` 把**第一个**用户设成 admin。代理为了让登录页
  // 可用而豁免了 /admin/login，于是「部署完成 → 运维还没走向导」这段时间里，
  // 任何先到的人注册一个账号就是管理员；运维随后走完向导只会多建**第二个**
  // 管理员，攻击者依然在。所以这条路在未初始化时必须关掉 —— 未初始化时
  // 也没有任何账号可登录，关掉它不影响正常使用。
  if (!isSetupCompletedInEnvFile()) {
    return { ok: false, error: 'setup_required' };
  }

  // 注册配额（成功也计数）。见 src/lib/auth/rate-limit.ts 的说明。
  if (!checkRegisterRate(ip)) {
    await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'register_rate_limited' });
    return { ok: false, error: 'too_many_attempts' };
  }

  try {
    const user = await registerUser(pool, email, password);
    recordRegister(ip);
    await recordLoginAttempt(pool, { email: user.email, ip, ok: true, reason: 'register' });
    await createSession({
      userId: user.id,
      email: user.email,
      role: user.role,
      epoch: user.session_epoch ?? 0,
    });
  } catch (e) {
    // ⚠ 必须记日志：这个 catch 把异常吞成了 'register_failed'，
    // 不记的话线上只能看到「注册失败」四个字，根因（DB 写入失败？
    //   session cookie 写不进去？用户表缺列？）完全看不出来。
    console.error('[register] 注册失败：', e);
    recordRegister(ip);
    await delay(LOGIN_DELAY_MS);
    if (e instanceof EmailTakenError) {
      await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'email_taken' });
      return { ok: false, error: 'email_taken' };
    }
    if (e instanceof PasswordTooShortError) {
      await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'password_too_short' });
      return { ok: false, error: 'password_too_short' };
    }
    if (e instanceof InvalidEmailError) {
      await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'invalid_email' });
      return { ok: false, error: 'invalid_email' };
    }
    await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'register_failed' });
    recordFailure(ip);
    return { ok: false, error: 'register_failed' };
  }
  redirect('/app');
}

export async function signInAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const ip = await clientIp();

  if (!checkRate(ip)) {
    await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'rate_limited' });
    return { ok: false, error: 'too_many_attempts' };
  }

  let target = '/app';
  try {
    const user = await signInUser(pool, email, password);
    await recordLoginAttempt(pool, { email: user.email, ip, ok: true, reason: null });
    await createSession({
      userId: user.id,
      email: user.email,
      role: user.role,
      epoch: user.session_epoch ?? 0,
    });
    resetRate(ip);
    target = resolvePostLoginTarget(formData.get('next'), user.role);
  } catch (e) {
    // 同上：吞掉异常前先记日志，否则「登录失败」没有任何线索。
    console.error('[signin] 登录失败：', e);
    await delay(LOGIN_DELAY_MS);
    recordFailure(ip);
    if (e instanceof BadCredentialsError) {
      await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'bad_credentials' });
      return { ok: false, error: 'bad_credentials' };
    }
    await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'signin_failed' });
    return { ok: false, error: 'signin_failed' };
  }
  redirect(target);
}
