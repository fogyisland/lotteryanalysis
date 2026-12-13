import { type NextRequest, NextResponse } from 'next/server';
import { checkStageAuth } from './src/lib/auth/admin-guard';
import { isDbConfigured } from './src/lib/db/config';

/**
 * 不重定向的路径。
 *
 * - /setup 及子路径：向导本身（否则会自己 redirects 自己 → 死循环）
 * - /admin/login：登录页。它自己会优雅处理「系统还没配好」
 *   （缺 SESSION_SECRET 时给一句人话，而不是 500）——
 *   如果把它也重定向到 /setup，而 /setup 又在「已初始化」时跳回 /admin/login，
 *   就是一个无限重定向。
 * - /api/*：API 不该被 302 到 HTML 页面（客户端拿到的应该是 JSON 错误）
 * - /_next/*、带扩展名的路径：静态资源
 */
function isSetupExempt(pathname: string): boolean {
  if (pathname === '/setup' || pathname.startsWith('/setup/')) return true;
  if (pathname === '/admin/login' || pathname === '/admin/logout') return true;
  // ⚠ 用 `=== '/api' || startsWith('/api/')` —— 只写 startsWith('/api/')
  // 的话，直接访问 `/api` 会被 302 到 /setup（HTML），
  // 而客户端期望的是 JSON 错误。
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  if (pathname.startsWith('/_next/')) return true;
  // Next 生成的图标 / OG 图没有扩展名（/icon?<id>、/opengraph-image?<id>），
  // 靠「带扩展名」判不出来，得显式列出来。
  //
  // ⚠ apple-icon / twitter-image 也是 Next 的 metadata 约定路由，
  // 漏了它们的话：将来加了 app/apple-icon.tsx，未初始化时这个请求会被
  // 302 到 /setup → 客户端拿到的是 HTML 而不是图标 → 图标裂掉。
  if (pathname === '/icon' || pathname === '/opengraph-image') return true;
  if (pathname === '/apple-icon' || pathname === '/twitter-image') return true;
  // favicon.ico / *.svg 之类
  if (/\.[a-z0-9]+$/i.test(pathname)) return true;
  return false;
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  // 数据库还没配置 → 全部送去 /setup。
  //
  // 为什么：首页是**纯营销页**（读本地文案，不查库），所以在还没配置数据库时
  // 也能正常渲染 —— 用户会以为「部署成功了」，实际后面每个功能都是空的。
  // 第一次部署最该看到的是初始化向导，不是营销首页。
  //
  // 判据是「数据库连不连得上」，**不是**「初始化走没走完」：
  //   · 用「初始化走没走完」（.env 里的 SETUP_COMPLETED 标记）会打断
  //     **/admin/login 的注册路径** —— 那条路径让首个账号自动成为管理员，
  //     是与向导并列的初始化方式，标记永远不会被写，于是 /admin 会被
  //     无限重定向到 /setup，管理员进不去后台。
  //   · 用「数据库配没配」则两边都通：向导配完连接 → 放行（用户仍在
  //     /setup 上继续第 ②③④ 步）；注册路径 → 放行（能进后台）。
  //
  // 注意：配置模板里的 MYSQL_* 必须**留空** —— 留成占位值会让这里误判成
  // 「已配置」，守卫等于没有（.env.example 现在就是留空的）。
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
