import { NextResponse, type NextRequest } from 'next/server';
import { getIronSession } from 'iron-session';
import { sessionOptions, toSessionPayload, type SessionPayload } from './session';

/**
 * 共享的会话读取（只读，不触发 save）。
 *
 * 缺 `SESSION_SECRET`（或它是占位值）时 sessionOptions() 会抛 —— 那时
 * **不能**让异常冒到代理里：代理抛异常 = 整个请求 500，于是 /app 与
 * /admin/* 全挂，用户看到的是「服务坏了」而不是「去 /setup 配一下密钥」。
 *
 * 所以这里把「密钥不可用」当成「没有会话」→ 守卫把人送去登录页，
 * 而登录页自己会给出一句人话（app/admin/login/page.tsx）。
 */
export async function readSession(request: NextRequest): Promise<SessionPayload | undefined> {
  const placeholder = new Response();
  let session;
  try {
    session = await getIronSession<SessionPayload>(request, placeholder, sessionOptions());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('SESSION_SECRET')) throw error;
    console.warn('[auth] 会话密钥不可用，按「未登录」处理：', message);
    return undefined;
  }
  // 兼容旧 cookie：没有 role 字段的历史会话按 member 处理
  return toSessionPayload(session);
}

/**
 * 阶段二（个人区 /app）与阶段三（后台 /admin）的分组守卫。
 * 两者都要求已登录；后台额外要求 admin 角色。
 */
export async function checkStageAuth(request: NextRequest): Promise<NextResponse | undefined> {
  const path = request.nextUrl.pathname;
  if (path === '/admin/login') return undefined;

  // 只守卫两个阶段区域；公开页面（含首页）直接放行。
  //
  // ⚠ 用「精确等于或以 / + 边界」判断，而不是 startsWith('/app')：
  // startsWith 会把 `/appfoo`、`/administrator`、`/apple-touch-icon` 这类
  // 路径也算成受保护区 —— 将来加了同名开头的公开路由，它会被莫名要求登录。
  const isAppArea = path === '/app' || path.startsWith('/app/');
  const isAdminArea = path === '/admin' || path.startsWith('/admin/');
  if (!isAppArea && !isAdminArea) return undefined;

  const session = await readSession(request);
  const loginUrl = new URL('/admin/login', request.url);

  // 未登录：个人区与后台都去登录页
  if (!session) {
    const target = `${path}${request.nextUrl.search}`;
    if (target && target !== '/') {
      loginUrl.searchParams.set('next', target);
    }
    const res = NextResponse.redirect(loginUrl, 302);
    // 记录原始目标，登录后可回跳
    res.headers.set('x-lottery-redirect', path);
    return res;
  }

  // 后台限管理员；非 admin 回个人区并带提示标记
  if (isAdminArea && session.role !== 'admin') {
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
