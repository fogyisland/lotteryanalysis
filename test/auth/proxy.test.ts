import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

// iron-session mock：可控返回值
const mockGetIronSession = vi.fn();
vi.mock('iron-session', () => ({
  getIronSession: (...args: unknown[]) => mockGetIronSession(...args),
}));

// admin-guard 的实现会 import sessionOptions（要 SESSION_SECRET）
process.env.SESSION_SECRET = 'a'.repeat(64);

import { checkAdminAuth } from '../../src/lib/auth/admin-guard';

function makeReq(path: string): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:6660'));
}

describe('checkAdminAuth', () => {
  beforeEach(() => mockGetIronSession.mockReset());

  it('passes /admin/login through without checking session', async () => {
    const r = await checkAdminAuth(makeReq('/admin/login'));
    expect(r).toBeUndefined();
    expect(mockGetIronSession).not.toHaveBeenCalled();
  });

  it('redirects unauthenticated /admin to /admin/login', async () => {
    mockGetIronSession.mockResolvedValue({ userId: 0 });
    const r = await checkAdminAuth(makeReq('/admin'));
    expect(r).toBeInstanceOf(NextResponse);
    expect(r!.headers.get('location')).toContain('/admin/login');
  });

  it('passes /admin through when session has userId', async () => {
    mockGetIronSession.mockResolvedValue({ userId: 42, email: 'a@b.c', role: 'admin', createdAt: 1 });
    const r = await checkAdminAuth(makeReq('/admin'));
    expect(r).toBeUndefined();
  });
});
