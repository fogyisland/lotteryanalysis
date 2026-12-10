'use server';

import { revalidatePath } from 'next/cache';
import { getActiveSession } from '../../../src/lib/auth/session';
import { pool } from '../../../src/lib/db/client';
import { writeAudit } from '../../../src/lib/audit';
import { clientIp } from '../../../src/lib/auth/client-ip';
import {
  createToken,
  revokeToken,
  maxScopeForRole,
  normalizeTtlDays,
  toTimestamp,
  MIN_TOKEN_TTL_DAYS,
  MAX_TOKEN_TTL_DAYS,
  type McpTokenScope,
} from '../../../src/lib/mcp/tokens';

export type McpTokenActionError =
  | 'no_session'
  | 'forbidden'
  | 'invalid_label'
  | 'invalid_ttl'
  | 'invalid_scope'
  | 'not_found'
  | 'unknown';

export type McpTokenActionResult =
  | { ok: true; token: string; scope: McpTokenScope; expiresAt: string }
  | { ok: false; error: McpTokenActionError };
export interface CreateTokenInput {
  label: string;
  scope: string;
  ttlDays: number;
}

function fail(error: McpTokenActionError): { ok: false; error: McpTokenActionError } {
  return { ok: false, error };
}

/**
 * 生成一个 MCP 令牌。
 *
 * 级别由**当前账号的角色**决定上限：普通成员最高只能拿查询级；
 * 管理员可以拿管理级（自助申请即生效）。
 *
 * 明文只在这次响应里返回 —— 之后无法找回（库里只存摘要）。
 */
export async function createMcpTokenAction(
  input: CreateTokenInput,
): Promise<McpTokenActionResult> {
  const session = await getActiveSession();
  if (!session) return fail('no_session');

  const label = input.label.trim();
  if (label.length === 0 || label.length > 64) return fail('invalid_label');

  const requested: McpTokenScope = input.scope === 'manage' ? 'manage' : 'query';
  if (input.scope !== 'query' && input.scope !== 'manage') return fail('invalid_scope');
  // 角色不够 → 不给发（不是「发了再降级」）
  if (requested === 'manage' && maxScopeForRole(session.role) !== 'manage') {
    return fail('forbidden');
  }

  const ttlDays = normalizeTtlDays(input.ttlDays);
  if (ttlDays < MIN_TOKEN_TTL_DAYS || ttlDays > MAX_TOKEN_TTL_DAYS) return fail('invalid_ttl');

  try {
    const { token, record } = await createToken(pool, {
      userId: session.userId,
      label,
      scope: requested,
      ttlDays,
    });
    await writeAudit(pool, {
      actorId: session.userId,
      actorEmail: session.email,
      action: 'mcp.token.create',
      targetType: 'mcp_token',
      targetId: String(record.id),
      detail: `${label}（${requested}，${ttlDays} 天）`,
      ip: await clientIp(),
    });
    revalidatePath('/app/mcp');
    return {
      ok: true,
      token,
      scope: requested,
      expiresAt: new Date(toTimestamp(record.expires_at)).toISOString(),
    };
  } catch (error) {
    console.error('createMcpTokenAction failed', error);
    return fail('unknown');
  }
}

/** 吊销自己的令牌（只能吊销自己的）。 */
export async function revokeMcpTokenAction(tokenId: number): Promise<{ ok: true } | { ok: false; error: McpTokenActionError }> {
  const session = await getActiveSession();
  if (!session) return fail('no_session');
  if (!Number.isInteger(tokenId) || tokenId <= 0) return fail('not_found');

  try {
    const revoked = await revokeToken(pool, tokenId, session.userId);
    if (!revoked) return fail('not_found');
    await writeAudit(pool, {
      actorId: session.userId,
      actorEmail: session.email,
      action: 'mcp.token.revoke',
      targetType: 'mcp_token',
      targetId: String(tokenId),
      ip: await clientIp(),
    });
    revalidatePath('/app/mcp');
    return { ok: true };
  } catch (error) {
    console.error(`revokeMcpTokenAction(${tokenId}) failed`, error);
    return fail('unknown');
  }
}
