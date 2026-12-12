import { type NextRequest, NextResponse } from 'next/server';
import { checkStageAuth } from './src/lib/auth/admin-guard';
import { isDbConfigured } from './src/lib/db/config';

/**
 * 不重定向的路径。
 *
 * - /setup 及子路径：向导本身（否则会自己 redirects 自己 → 死循环）
 * - /api/*：API 不该被 302 到 HTML 页面（客户端拿到的应该是 JSON 错误）
 * - /_next/*、带扩展名的路径：静态资源
 */
function isSetupExempt(pathname: string): boolean {
  if (pathname === '/setup' || pathname.startsWith('/setup/')) return true;
  if (pathname.startsWith('/api/')) return true;
  if (pathname.startsWith('/_next/')) return true;
  // favicon.ico / icon / *.svg 之类
  if (/\.[a-z0-9]+$/i.test(pathname)) return true;
  return false;
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  // 系统还没初始化（没有数据库连接）→ 全部送去 /setup。
  //
  // 为什么需要：首页是**纯营销页**（读本地文案，不查库），所以在没配数据库时
  // 也能正常渲染 —— 用户会以为「部署成功了」，实际后面每个功能都是空的。
  // 第一次部署最该看到的是初始化向导，不是营销首页。
  //
  // 放这里（proxy）而不是某个页面里：只有一处判断，覆盖所有路由。
  // Next 16 的 proxy 默认跑在 Node.js 运行时，能读 process.env 与配置文件。
  if (!isDbConfigured() && !isSetupExempt(request.nextUrl.pathname)) {
    // 用 302 而不是 NextResponse.redirect 的默认 307：
    // 307 会**保留请求方法**，Server Action 的 POST 被重定向后会变成
    // 「POST /setup」—— 方法不对。302 会让浏览器转成 GET。
    // （与 admin-guard 里的登录跳转保持一致。）
    return NextResponse.redirect(new URL('/setup', request.url), 302);
  }

  const blocked = await checkStageAuth(request);
  return blocked ?? NextResponse.next();
}

export const config = {
  // 三阶段：/(marketing) 公开；/app 登录后个人区；/admin 管理员后台
  //
  // matcher 从「只覆盖 /app 与 /admin」改成「覆盖除静态资源外的全部路径」：
  // 「未初始化 → 去 /setup」这条守卫必须拦得住首页，否则用户看到的还是营销页。
  matcher: ['/((?!_next/static|_next/image).*)'],
};
