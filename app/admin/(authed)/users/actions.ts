'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminAction } from '../../../../src/lib/auth/admin-action';
import type { UserRole } from '../../../../src/lib/auth/session';
import { pool } from '../../../../src/lib/db/client';
import { writeAudit } from '../../../../src/lib/audit';
import {
  bumpSessionEpoch, countAdmins, createUser, deleteUser, listUsers, resetUserPassword, updateUserRole,
} from '../../../../src/lib/auth/users';
import { revokeUserTokens } from '../../../../src/lib/mcp/tokens';
import {
  EmailTakenError, InvalidEmailError, PasswordTooShortError,
} from '../../../../src/lib/auth/errors';

export type UserActionError =
  | 'no_session' | 'forbidden' | 'invalid_user' | 'invalid_email' | 'password_too_short'
  | 'email_taken' | 'not_found' | 'last_admin' | 'self_delete' | 'self_role' | 'unknown';

export type UserActionResult =
  | { ok: true }
  | { ok: false; error: UserActionError };

export interface CreateUserInput {
  email: string;
  password: string;
  role: string;
}

function toUserId(raw: number): number | null {
  return Number.isInteger(raw) && raw > 0 ? raw : null;
}

function fail(error: UserActionError): UserActionResult {
  return { ok: false, error };
}

/**
 * 调整用户角色。安全护栏：
 * - 不能修改自己的角色（避免误操作把自己踢出后台）
 * - 不能把最后一个管理员降级（否则后台永久锁死）
 */
export async function setUserRoleAction(userId: number, role: string): Promise<UserActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return fail(guard.error);
  if (role !== 'admin' && role !== 'member') return fail('invalid_user');

  const id = toUserId(userId);
  if (id === null) return fail('invalid_user');
  if (id === guard.session.userId) return fail('self_role');

  try {
    const users = await listUsers(pool);
    const target = users.find((user) => user.id === id);
    if (!target) return fail('not_found');

    if (target.role === 'admin' && role === 'member' && (await countAdmins(pool)) <= 1) {
      return fail('last_admin');
    }
    if (target.role === role) return { ok: true };

    await updateUserRole(pool, id, role as UserRole);
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'user.role',
      targetType: 'user',
      targetId: String(id),
      detail: `${target.email}: ${target.role} → ${role}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/users');
    return { ok: true };
  } catch (err) {
    console.error(`setUserRoleAction(${userId}, ${role}) failed`, err);
    return fail('unknown');
  }
}

/**
 * 删除用户。同样保护当前账号与最后一个管理员；
 * 该用户名下的历史任务会被解绑而不是删除。
 */
export async function deleteUserAction(userId: number): Promise<UserActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return fail(guard.error);

  const id = toUserId(userId);
  if (id === null) return fail('invalid_user');
  if (id === guard.session.userId) return fail('self_delete');

  try {
    const users = await listUsers(pool);
    const target = users.find((user) => user.id === id);
    if (!target) return fail('not_found');

    if (target.role === 'admin' && (await countAdmins(pool)) <= 1) {
      return fail('last_admin');
    }

    await deleteUser(pool, id);
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'user.delete',
      targetType: 'user',
      targetId: String(id),
      detail: target.email,
      ip: guard.ip,
    });
    revalidatePath('/admin/users');
    return { ok: true };
  } catch (err) {
    console.error(`deleteUserAction(${userId}) failed`, err);
    return fail('unknown');
  }
}

/** 后台新建账号：邮箱 + 密码 + 角色，管理员可指定是否直接给后台权限。 */
export async function createUserAction(input: CreateUserInput): Promise<UserActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return fail(guard.error);

  const email = input.email.trim().toLowerCase();
  const role = input.role === 'admin' ? 'admin' : 'member';
  if (input.role !== 'admin' && input.role !== 'member') return fail('invalid_user');

  try {
    const created = await createUser(pool, { email, password: input.password, role });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'user.create',
      targetType: 'user',
      targetId: String(created.id),
      detail: `${created.email} (${role})`,
      ip: guard.ip,
    });
    revalidatePath('/admin/users');
    return { ok: true };
  } catch (err) {
    if (err instanceof EmailTakenError) return fail('email_taken');
    if (err instanceof PasswordTooShortError) return fail('password_too_short');
    if (err instanceof InvalidEmailError) return fail('invalid_email');
    console.error('createUserAction failed', err);
    return fail('unknown');
  }
}

/**
 * 重置密码：同时让该用户所有旧会话立即失效，**并吊销他的 MCP 令牌**。
 *
 * 为什么要连带吊销令牌：重置密码是「账号凭据可能泄露」的应急处置。如果只断网页
 * 会话、留着 MCP 令牌，那等于没改 —— 泄露者照样能用令牌调接口。
 */
export async function resetPasswordAction(userId: number, password: string): Promise<UserActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return fail(guard.error);

  const id = toUserId(userId);
  if (id === null) return fail('invalid_user');

  try {
    const target = (await listUsers(pool)).find((user) => user.id === id);
    if (!target) return fail('not_found');

    await resetUserPassword(pool, id, password);
    const revokedTokens = await revokeUserTokens(pool, id);
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'user.reset_password',
      targetType: 'user',
      targetId: String(id),
      detail: `${target.email}（同时吊销 ${revokedTokens} 个 MCP 令牌）`,
      ip: guard.ip,
    });
    revalidatePath('/admin/users');
    return { ok: true };
  } catch (err) {
    if (err instanceof PasswordTooShortError) return fail('password_too_short');
    console.error(`resetPasswordAction(${userId}) failed`, err);
    return fail('unknown');
  }
}

/** 强制下线：session_epoch +1，旧 cookie 下次访问即被判失效。 */
export async function forceLogoutAction(userId: number): Promise<UserActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return fail(guard.error);

  const id = toUserId(userId);
  if (id === null) return fail('invalid_user');

  try {
    const target = (await listUsers(pool)).find((user) => user.id === id);
    if (!target) return fail('not_found');

    const epoch = await bumpSessionEpoch(pool, id);
    if (epoch === null) return fail('not_found');

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'user.force_logout',
      targetType: 'user',
      targetId: String(id),
      detail: `${target.email} (epoch → ${epoch})`,
      ip: guard.ip,
    });
    revalidatePath('/admin/users');
    return { ok: true };
  } catch (err) {
    console.error(`forceLogoutAction(${userId}) failed`, err);
    return fail('unknown');
  }
}
