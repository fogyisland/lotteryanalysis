'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { openDb, DEFAULT_DB_PATH } from '../../../src/lib/db/client';
import { registerUser, signInUser } from '../../../src/lib/auth/users';
import { createSession } from '../../../src/lib/auth/session';
import { checkRate, recordFailure, resetRate } from '../../../src/lib/auth/rate-limit';
import {
  BadCredentialsError, RegistrationClosedError, PasswordTooShortError, InvalidEmailError,
} from '../../../src/lib/auth/errors';

const LOGIN_DELAY_MS = 500;

export interface ActionResult {
  ok: boolean;
  error?: string;
}

/** x-forwarded-for 第一个；fallback 到 'unknown'。 */
async function clientIp(): Promise<string> {
  const h = await headers();
  const xff = h.get('x-forwarded-for');
  if (xff) return xff.split(',')[0]!.trim();
  return 'unknown';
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

  if (!checkRate(ip)) return { ok: false, error: 'too_many_attempts' };

  try {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    const user = await registerUser(db, email, password);
    await createSession({ userId: user.id, email: user.email });
    resetRate(ip);
  } catch (e) {
    await delay(LOGIN_DELAY_MS);
    if (e instanceof RegistrationClosedError) return { ok: false, error: 'registration_closed' };
    if (e instanceof PasswordTooShortError) return { ok: false, error: 'password_too_short' };
    if (e instanceof InvalidEmailError) return { ok: false, error: 'invalid_email' };
    recordFailure(ip);
    return { ok: false, error: 'register_failed' };
  }
  redirect('/admin');
}

export async function signInAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const ip = await clientIp();

  if (!checkRate(ip)) return { ok: false, error: 'too_many_attempts' };

  try {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    const user = await signInUser(db, email, password);
    await createSession({ userId: user.id, email: user.email });
    resetRate(ip);
  } catch (e) {
    await delay(LOGIN_DELAY_MS);
    recordFailure(ip);
    if (e instanceof BadCredentialsError) return { ok: false, error: 'bad_credentials' };
    return { ok: false, error: 'signin_failed' };
  }
  redirect('/admin');
}
