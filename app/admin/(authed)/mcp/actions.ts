'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminAction } from '../../../../src/lib/auth/admin-action';
import { pool } from '../../../../src/lib/db/client';
import { writeAudit } from '../../../../src/lib/audit';
import { revokeToken, listAllTokens } from '../../../../src/lib/mcp/tokens';

export type AdminTokenActionError = 'no_session' | 'forbidden' | 'not_found' | 'unknown';

export type AdminTokenActionResult =
  | { ok: true }
  | { ok: false; error: AdminTokenActionError };

/** 后台强制吊销任意用户的令牌（用户泄露了令牌时的止血手段）。 */
export async function adminRevokeMcpTokenAction(
  tokenId: number,
): Promise<AdminTokenActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  if (!Number.isInteger(tokenId) || tokenId <= 0) return { ok: false, error: 'not_found' };

  try {
    const target = (await listAllTokens(pool, 1000)).find((token) => token.id === tokenId);
    if (!target) return { ok: false, error: 'not_found' };

    const revoked = await revokeToken(pool, tokenId);
    if (!revoked) return { ok: false, error: 'not_found' };

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'mcp.token.revoke',
      targetType: 'mcp_token',
      targetId: String(tokenId),
      detail: `${target.email} · ${target.label}（${target.scope}）`,
      ip: guard.ip,
    });
    revalidatePath('/admin/mcp');
    return { ok: true };
  } catch (error) {
    console.error(`adminRevokeMcpTokenAction(${tokenId}) failed`, error);
    return { ok: false, error: 'unknown' };
  }
}
