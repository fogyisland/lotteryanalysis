import type { NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { pool } from '../../../../src/lib/db/client';
import { getAdminSession, forbiddenResponse } from '../../../../src/lib/auth/admin-api';
import { clientIp } from '../../../../src/lib/auth/client-ip';
import { writeAudit } from '../../../../src/lib/audit';
import {
  installModelBundle, ModelBundleError, parseModelBundle, type InstalledModel,
} from '../../../../src/lib/train/model-bundle';
import { archiveCurrentModel } from '../../../../src/lib/predict/model-versions';
import { findRunningTrainJobForGame } from '../../../../src/lib/train/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 模型包上限：单个权重约 1MB，32MB 足够容纳两个文件的 ZIP。 */
const MAX_FILE_BYTES = 32 * 1024 * 1024;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** POST /api/models/import —— 上传本地训练产物 ZIP（仅管理员）。 */
export async function POST(request: NextRequest): Promise<Response> {
  const session = await getAdminSession();
  if (!session) return forbiddenResponse();

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return json({ ok: false, error: 'invalid_body' }, 400);
  }

  const file = formData.get('file');
  if (!(file instanceof File)) return json({ ok: false, error: 'missing_file' }, 400);
  if (file.size === 0) return json({ ok: false, error: 'empty_file' }, 400);
  if (file.size > MAX_FILE_BYTES) {
    return json({ ok: false, error: 'file_too_large', maxBytes: MAX_FILE_BYTES, message: `文件超过 ${formatBytes(MAX_FILE_BYTES)} 上限` }, 413);
  }

  let installed: InstalledModel;
  let archivedVersion: string | null = null;
  try {
    const bundle = parseModelBundle(Buffer.from(await file.arrayBuffer()));
    const running = await findRunningTrainJobForGame(bundle.gameCode);
    if (running) {
      return json({ ok: false, error: 'job_running', existingJobUuid: running.jobUuid }, 409);
    }
    // 覆盖前先把旧的当前模型存进 history/：它可能已经产生了评测记录，
    // 不归档的话「选择历史版本预测」里那些记录就永远加载不出对应权重了。
    // 归档失败不阻断导入（新模型本身是完好的），只记日志。
    archivedVersion = archiveCurrentModel(bundle.gameCode, bundle.zone);
    installed = installModelBundle(bundle);
  } catch (error) {
    if (error instanceof ModelBundleError) {
      const status = error.code === 'install_failed' ? 500 : 400;
      if (status === 500) console.error('[train] 导入模型写入失败：', error);
      return json({ ok: false, error: error.code, message: error.message }, status);
    }
    console.error('[train] 导入模型失败：', error);
    return json({ ok: false, error: 'import_failed' }, 500);
  }

  try {
    await writeAudit(pool, {
      actorId: session.userId,
      actorEmail: session.email,
      action: 'model.import',
      targetType: 'game',
      targetId: installed.gameCode,
      detail: `zone=${installed.zone} model=${formatBytes(installed.modelBytes)} weights=${formatBytes(installed.weightsBytes)} file=${file.name.slice(0, 128)}`
        + (archivedVersion ? ` archived=${archivedVersion}` : ''),
      ip: await clientIp(),
    });
  } catch (auditError) {
    // 模型已经落盘，审计失败不影响导入结果，只记日志。
    console.error('[train] 写训练导入审计失败：', auditError);
  }

  revalidatePath('/admin/train');
  return json({
    ok: true,
    model: {
      gameCode: installed.gameCode,
      zone: installed.zone,
      modelBytes: installed.modelBytes,
      weightsBytes: installed.weightsBytes,
      archivedVersion,
    },
  });
}
