import { type NextRequest, NextResponse } from 'next/server';
import { checkStageAuth } from './src/lib/auth/admin-guard';

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const blocked = await checkStageAuth(request);
  return blocked ?? NextResponse.next();
}

export const config = {
  // 三阶段：/(marketing) 公开；/app 登录后个人区；/admin 管理员后台
  matcher: ['/app/:path*', '/admin/:path*'],
};
