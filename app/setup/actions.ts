'use server';

import { redirect } from 'next/navigation';
import { pool } from '../../src/lib/db/client';
import { countUsers, registerUser } from '../../src/lib/auth/users';
import { createSession } from '../../src/lib/auth/session';
import { writeSetting } from '../../src/lib/settings';
import { seedDatabase } from '../../src/lib/db/seed';
import { checkRate, recordFailure, resetRate } from '../../src/lib/auth/rate-limit';
import { clientIp } from '../../src/lib/auth/client-ip';
import type { SetupResult, NotifySetupResult } from './action-types';

export type { SetupResult, NotifySetupResult } from './action-types';

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 步骤 1：创建首个管理员账号并建立会话。 */
export async function setupAdminAction(
  _prev: SetupResult | null,
  formData: FormData,
): Promise<SetupResult> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const confirm = String(formData.get('confirm') ?? '');
  const ip = await clientIp();

  if (!checkRate(ip)) return { ok: false, error: 'too_many_attempts' };
  if (password !== confirm) return { ok: false, error: 'password_mismatch' };
  if (await countUsers(pool) > 0) return { ok: false, error: 'already_initialized' };

  try {
    const user = await registerUser(pool, email, password);
    // 初始化种子：8 个彩种 + 默认设置，保证进入系统后即可采集
    await seedDatabase(pool);
    await createSession({
      userId: user.id,
      email: user.email,
      role: user.role,
      epoch: user.session_epoch ?? 0,
    });
    resetRate(ip);
    return { ok: true };
  } catch (e) {
    await delay(500);
    recordFailure(ip);
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('password_too_short')) return { ok: false, error: 'password_too_short' };
    if (msg.includes('invalid_email')) return { ok: false, error: 'invalid_email' };
    if (msg.includes('email_taken')) return { ok: false, error: 'email_taken' };
    return { ok: false, error: 'unknown' };
  }
}

/** 步骤 2：可选通知配置；保存后进入个人空间。 */
export async function setupNotifyAction(
  _prev: NotifySetupResult | null,
  formData: FormData,
): Promise<NotifySetupResult> {
  const wecomUrl = String(formData.get('wecomUrl') ?? '').trim();
  const smtpHost = String(formData.get('smtpHost') ?? '').trim();
  const smtpPort = Number(formData.get('smtpPort') ?? 587);
  const smtpUser = String(formData.get('smtpUser') ?? '').trim();
  const smtpPass = String(formData.get('smtpPass') ?? '');
  const smtpFrom = String(formData.get('smtpFrom') ?? '').trim();
  const smtpTo = String(formData.get('smtpTo') ?? '').trim();

  try {
    if (wecomUrl) {
      if (!/^https?:\/\//.test(wecomUrl)) return { ok: false, error: 'invalid_wecom' };
      await writeSetting(pool, 'notify', {
        channels: [{
          id: 'setup-group',
          name: '初始化群',
          webhookUrl: wecomUrl,
          enabled: true,
          events: ['test', 'collect_done', 'new_draw', 'job_failed', 'watchdog', 'schedule_failed', 'predict'],
        }],
      });
    }
    if (smtpHost && smtpTo) {
      if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
        return { ok: false, error: 'invalid_smtp' };
      }
      await writeSetting(pool, 'smtp', {
        enabled: true,
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        user: smtpUser,
        pass: smtpPass,
        from: smtpFrom || smtpUser,
        to: smtpTo.split(/[,;，；\n]/).map((x) => x.trim()).filter(Boolean),
        events: ['test', 'collect_done', 'new_draw', 'job_failed', 'watchdog', 'schedule_failed', 'predict'],
      });
    }
    return { ok: true };
  } catch (e) {
    console.error('[setup] save notify failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

export async function finishSetupAction(): Promise<never> {
  redirect('/app');
}

export async function redirectToLoginAction(): Promise<never> {
  redirect('/admin/login');
}
