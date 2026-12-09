import { NextResponse, type NextRequest } from 'next/server';
import { getIronSession } from 'iron-session';
import { sessionOptions, type SessionPayload } from './session';

/** 共享的会话读取（只读，不触发 save）。 */
export async function readSession(request: NextRequest): Promise<SessionPayload | undefined> {
  const placeholder = new Response();
  const session = await getIronSession<SessionPayload>(request, placeholder, sessionOptions());
  // 兼容旧 cookie：没有 role 字段的历史会话按 member 处理
  if (!session.userId) return undefined;
  return { ...session, role: session.role ?? 'member' };
}

/**
 * 阶段二（个人区 /app）与阶段三（后台 /admin）的分组守卫。
 * 两者都要求已登录；后台额外要求 admin 角色。
 */
export async function checkStageAuth(request: NextRequest): Promise<NextResponse | undefined> {
  const path = request.nextUrl.pathname;
  if (path === '/admin/login') return undefined;

  // 只守卫两个阶段区域；公开页面（含首页）直接放行
  if (!path.startsWith('/app') && !path.startsWith('/admin')) return undefined;

  const session = await readSession(request);
  const loginUrl = new URL('/admin/login', request.url);

  // 未登录：个人区与后台都去登录页
  if (!session) {
    const res = NextResponse.redirect(loginUrl, 302);
    // 记录原始目标，登录后可回跳（登录 action 默认跳 /app）
    res.headers.set('x-lottery-redirect', path);
    return res;
  }

  // 后台限管理员；非 admin 回个人区并带提示标记
  if (path.startsWith('/admin') && session.role !== 'admin') {
    const appUrl = new URL('/app', request.url);
    appUrl.searchParams.set('notice', 'admin_only');
    return NextResponse.redirect(appUrl, 302);
  }

  return undefined;
}

/** 保留旧名，供既有测试与调用点使用。 */
export async function checkAdminAuth(request: NextRequest): Promise<NextResponse | undefined> {
  return checkStageAuth(request);
}
