import { NextResponse, type NextRequest } from 'next/server';
import { destroySession } from '../../../src/lib/auth/session';

export async function POST(request: NextRequest) {
  await destroySession();
  return NextResponse.redirect(new URL('/admin/login', request.url), 302);
}