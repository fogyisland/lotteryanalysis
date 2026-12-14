import type { NextRequest } from 'next/server';
import { pool } from '../../../../../src/lib/db/client';
import { getAdminSession, forbiddenResponse } from '../../../../../src/lib/auth/admin-api';
import { clientIp } from '../../../../../src/lib/auth/client-ip';
import { writeAudit } from '../../../../../src/lib/audit';
import { GAME_META } from '../../../../../src/lib/predict/game-meta';
import { exportModelBundle, ModelBundleError } from '../../../../../src/lib/train/model-bundle';
import type { ModelZone } from '../../../../../src/lib/predict/model-paths';
import type { GameCode } from '../../../../lib/games';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** 形如 20261209-1730，避免中文/空格进入 Content-Disposition。 */
function stamp(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/** GET /admin/train/export?game=ssq[&zone=special] —— 下载单彩种模型 ZIP（仅管理员）。 */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getAdminSession();
  if (!session) return forbiddenResponse();

  const game = request.nextUrl.searchParams.get('game') ?? '';
  if (!Object.prototype.hasOwnProperty.call(GAME_META, game)) {
    return json({ ok: false, error: 'unknown_game' }, 400);
  }
  const zoneParam = request.nextUrl.searchParams.get('zone') ?? 'main';
  if (zoneParam !== 'main' && zoneParam !== 'special') {
    return json({ ok: false, error: 'invalid_params', message: 'zone 只支持 main / special' }, 400);
  }
  const zone: ModelZone = zoneParam;

  try {
    const zip = exportModelBundle(game as GameCode, new Date(), zone);
    const fileName = `lottery-model-${game}${zone === 'special' ? '-special' : ''}-${stamp(new Date())}.zip`;
    await writeAudit(pool, {
      actorId: session.userId,
      actorEmail: session.email,
      action: 'model.export',
      targetType: 'game',
      targetId: game,
      detail: `zone=${zone} file=${fileName} bytes=${zip.length}`,
      ip: await clientIp(),
    });
    return new Response(new Uint8Array(zip), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': String(zip.length),
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    if (error instanceof ModelBundleError) {
      const status = error.code === 'missing_model' || error.code === 'missing_weights' ? 404 : 400;
      return json({ ok: false, error: error.code, message: error.message }, status);
    }
    console.error('[train] 导出模型失败：', error);
    return json({ ok: false, error: 'export_failed' }, 500);
  }
}
