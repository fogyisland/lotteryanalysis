'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminAction } from '../../../../src/lib/auth/admin-action';
import { pool } from '../../../../src/lib/db/client';
import { toMySQLDatetime } from '../../../../src/lib/db/util';
import { writeAudit } from '../../../../src/lib/audit';

export type DataActionError =
  | 'no_session' | 'forbidden' | 'not_found' | 'invalid_target'
  | 'invalid_payload' | 'delete_failed' | 'unknown';

export type DataActionResult =
  | { ok: true; deleted: number }
  | { ok: false; error: DataActionError };

export type DrawUpdateResult =
  | { ok: true }
  | { ok: false; error: DataActionError };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUMBER_RE = /^\d{1,3}$/;

export interface DrawUpdateInput {
  drawDate: string;
  numbersMain: string;
  numbersSpecial: string;
  salesAmount: string;
  poolAmount: string;
}

function parseNumberList(raw: string, max: number): string[] | null {
  const tokens = raw.split(/[\s,，]+/).map((item) => item.trim()).filter(Boolean);
  if (tokens.length === 0 || tokens.length > max) return null;
  if (tokens.some((token) => !NUMBER_RE.test(token))) return null;
  return tokens.map((token) => token.padStart(2, '0'));
}

function parseAmount(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return undefined;
  return value;
}

/**
 * 删除单期开奖记录。奖级与中奖地区通过外键级联删除，
 * 因此这里只需要删 draws 一行。仅管理员可执行。
 */
export async function deleteDrawAction(gameCode: string, issue: string): Promise<DataActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  if (!gameCode || !issue) return { ok: false, error: 'invalid_target' };

  try {
    const [result] = await pool.query(
      'DELETE FROM draws WHERE game_code = ? AND issue = ?',
      [gameCode, issue],
    );
    const deleted = (result as { affectedRows?: number }).affectedRows ?? 0;
    if (deleted === 0) return { ok: false, error: 'not_found' };

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'draw.delete',
      targetType: 'draw',
      targetId: `${gameCode}/${issue}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/data');
    revalidatePath('/admin');
    return { ok: true, deleted };
  } catch (err) {
    console.error(`deleteDrawAction(${gameCode}, ${issue}) failed`, err);
    return { ok: false, error: 'delete_failed' };
  }
}

/** 批量删除：一次请求最多 200 期，按彩种分组删除。 */
export async function deleteDrawsAction(
  targets: Array<{ gameCode: string; issue: string }>,
): Promise<DataActionResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > 200) {
    return { ok: false, error: 'invalid_target' };
  }
  if (targets.some((t) => !t.gameCode || !t.issue)) {
    return { ok: false, error: 'invalid_target' };
  }

  try {
    const byGame = new Map<string, string[]>();
    for (const target of targets) {
      const list = byGame.get(target.gameCode) ?? [];
      list.push(target.issue);
      byGame.set(target.gameCode, list);
    }

    let deleted = 0;
    for (const [gameCode, issues] of byGame) {
      const placeholders = issues.map(() => '?').join(', ');
      const [result] = await pool.query(
        `DELETE FROM draws WHERE game_code = ? AND issue IN (${placeholders})`,
        [gameCode, ...issues],
      );
      deleted += (result as { affectedRows?: number }).affectedRows ?? 0;
    }

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'draw.batch_delete',
      targetType: 'draw',
      targetId: `${deleted} 期`,
      detail: targets.map((t) => `${t.gameCode}/${t.issue}`).join(', '),
      ip: guard.ip,
    });
    revalidatePath('/admin/data');
    revalidatePath('/admin');
    return { ok: true, deleted };
  } catch (err) {
    console.error('deleteDrawsAction failed', err);
    return { ok: false, error: 'delete_failed' };
  }
}

/** 编辑单期开奖：号码以空格/逗号分隔重新解析为 JSON 数组。 */
export async function updateDrawAction(
  gameCode: string,
  issue: string,
  input: DrawUpdateInput,
): Promise<DrawUpdateResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  if (!gameCode || !issue) return { ok: false, error: 'invalid_target' };

  if (!DATE_RE.test(input.drawDate.trim())) return { ok: false, error: 'invalid_payload' };
  const main = parseNumberList(input.numbersMain, 20);
  const special = input.numbersSpecial.trim() === '' ? [] : parseNumberList(input.numbersSpecial, 10);
  if (!main || !special) return { ok: false, error: 'invalid_payload' };
  const sales = parseAmount(input.salesAmount);
  const poolAmount = parseAmount(input.poolAmount);
  if (sales === undefined || poolAmount === undefined) return { ok: false, error: 'invalid_payload' };

  try {
    const [result] = await pool.query(
      `UPDATE draws
          SET draw_date = ?, numbers_main = ?, numbers_special = ?,
              sales_amount = ?, pool_amount = ?, fetched_at = ?
        WHERE game_code = ? AND issue = ?`,
      [
        input.drawDate.trim(),
        JSON.stringify(main),
        JSON.stringify(special),
        sales,
        poolAmount,
        toMySQLDatetime(new Date().toISOString()),
        gameCode,
        issue,
      ],
    );
    const changed = (result as { affectedRows?: number }).affectedRows ?? 0;
    if (changed === 0) return { ok: false, error: 'not_found' };

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'draw.update',
      targetType: 'draw',
      targetId: `${gameCode}/${issue}`,
      detail: `主号 ${main.join(' ')}${special.length > 0 ? ` 特殊号 ${special.join(' ')}` : ''}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/data');
    return { ok: true };
  } catch (err) {
    console.error(`updateDrawAction(${gameCode}, ${issue}) failed`, err);
    return { ok: false, error: 'unknown' };
  }
}
