import { NextResponse, type NextRequest } from 'next/server';
import { getIronSession } from 'iron-session';
import { sessionOptions, type SessionPayload } from './session';

export async function checkAdminAuth(request: NextRequest): Promise<NextResponse | undefined> {
  // /admin/login 永远放行（登录页本身不能被 redirect 拦截）
  if (request.nextUrl.pathname === '/admin/login') return undefined;

  // 只读检查 session：传一个 placeholder Response（不会调用 save/destroy）
  const placeholder = new Response();
  const session = await getIronSession<SessionPayload>(request, placeholder, sessionOptions());
  if (session.userId) return undefined;

  const loginUrl = new URL('/admin/login', request.url);
  return NextResponse.redirect(loginUrl, 302);
}
