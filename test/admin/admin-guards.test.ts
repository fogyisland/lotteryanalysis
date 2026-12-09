import '../_lib/mock-client.js';
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as session from '../../src/lib/auth/session';

// revalidatePath 需要 Next 请求上下文；纯守卫测试里直接置空。
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const ADMIN = { userId: 1, email: 'admin@x.com', role: 'admin' as const, createdAt: 1 };
const MEMBER = { userId: 2, email: 'member@x.com', role: 'member' as const, createdAt: 1 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('后台新增操作的角色守卫', () => {
  it('setUserRoleAction：未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { setUserRoleAction } = await import('../../app/admin/(authed)/users/actions');
    expect(await setUserRoleAction(2, 'admin')).toEqual({ ok: false, error: 'no_session' });
  });

  it('setUserRoleAction：普通成员返回 forbidden', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(MEMBER);
    const { setUserRoleAction } = await import('../../app/admin/(authed)/users/actions');
    expect(await setUserRoleAction(2, 'admin')).toEqual({ ok: false, error: 'forbidden' });
  });

  it('setUserRoleAction：非法角色返回 invalid_user', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const { setUserRoleAction } = await import('../../app/admin/(authed)/users/actions');
    expect(await setUserRoleAction(2, 'owner')).toEqual({ ok: false, error: 'invalid_user' });
  });

  it('setUserRoleAction：不能修改自己的角色', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const { setUserRoleAction } = await import('../../app/admin/(authed)/users/actions');
    expect(await setUserRoleAction(1, 'member')).toEqual({ ok: false, error: 'self_role' });
  });

  it('deleteUserAction：不能删除自己', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(ADMIN);
    const { deleteUserAction } = await import('../../app/admin/(authed)/users/actions');
    expect(await deleteUserAction(1)).toEqual({ ok: false, error: 'self_delete' });
  });

  it('deleteUserAction：普通成员返回 forbidden', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(MEMBER);
    const { deleteUserAction } = await import('../../app/admin/(authed)/users/actions');
    expect(await deleteUserAction(2)).toEqual({ ok: false, error: 'forbidden' });
  });

  it('deleteDrawAction：未登录/非管理员/缺参数的守卫', async () => {
    const { deleteDrawAction } = await import('../../app/admin/(authed)/data/actions');
    vi.spyOn(session, 'getSession').mockResolvedValueOnce(undefined);
    expect(await deleteDrawAction('ssq', '2026140')).toEqual({ ok: false, error: 'no_session' });
    vi.spyOn(session, 'getSession').mockResolvedValueOnce(MEMBER);
    expect(await deleteDrawAction('ssq', '2026140')).toEqual({ ok: false, error: 'forbidden' });
    vi.spyOn(session, 'getSession').mockResolvedValueOnce(ADMIN);
    expect(await deleteDrawAction('', '')).toEqual({ ok: false, error: 'invalid_target' });
  });

  it('cleanupFinishedJobsAction：默认天数合法、守卫生效', async () => {
    const { cleanupFinishedJobsAction } = await import('../../app/admin/(authed)/jobs/actions');
    vi.spyOn(session, 'getSession').mockResolvedValueOnce(undefined);
    expect(await cleanupFinishedJobsAction()).toEqual({ ok: false, error: 'no_session' });
    vi.spyOn(session, 'getSession').mockResolvedValueOnce(MEMBER);
    expect(await cleanupFinishedJobsAction()).toEqual({ ok: false, error: 'forbidden' });
    vi.spyOn(session, 'getSession').mockResolvedValueOnce(ADMIN);
    expect(await cleanupFinishedJobsAction(0)).toEqual({ ok: false, error: 'invalid_days' });
    vi.spyOn(session, 'getSession').mockResolvedValueOnce(ADMIN);
    expect(await cleanupFinishedJobsAction(366)).toEqual({ ok: false, error: 'invalid_days' });
  });
});
