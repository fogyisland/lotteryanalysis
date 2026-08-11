import { type NextRequest, NextResponse } from 'next/server';
import { checkAdminAuth } from './src/lib/auth/admin-guard';

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const blocked = await checkAdminAuth(request);
  return blocked ?? NextResponse.next();
}

export const config = {
  matcher: ['/admin/:path*'],
};
