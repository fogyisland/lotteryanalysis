'use server';

import { redirect } from 'next/navigation';
import { pool } from '../../../src/lib/db/client';
import { registerUser, signInUser } from '../../../src/lib/auth/users';
import { createSession } from '../../../src/lib/auth/session';
import { checkRate, recordFailure, resetRate } from '../../../src/lib/auth/rate-limit';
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

export async function registerAction(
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

  try {
    const user = await registerUser(pool, email, password);
    await recordLoginAttempt(pool, { email: user.email, ip, ok: true, reason: 'register' });
    await createSession({
      userId: user.id,
      email: user.email,
      role: user.role,
      epoch: user.session_epoch ?? 0,
    });
    resetRate(ip);
  } catch (e) {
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
  } catch (e) {
    await delay(LOGIN_DELAY_MS);
    recordFailure(ip);
    if (e instanceof BadCredentialsError) {
      await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'bad_credentials' });
      return { ok: false, error: 'bad_credentials' };
    }
    await recordLoginAttempt(pool, { email, ip, ok: false, reason: 'signin_failed' });
    return { ok: false, error: 'signin_failed' };
  }
  redirect('/app');
}
