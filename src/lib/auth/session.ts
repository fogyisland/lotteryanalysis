import type { SessionOptions } from 'iron-session';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';

export interface SessionPayload {
  userId: number;
  email: string;
  createdAt: number;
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

export async function createSession(payload: Omit<SessionPayload, 'createdAt'>): Promise<void> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  session.userId = payload.userId;
  session.email = payload.email;
  session.createdAt = Date.now();
  await session.save();
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  session.destroy();
}