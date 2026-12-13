import type { NextRequest } from 'next/server';
import { pool } from '../../../../src/lib/db/client';
import { getAdminSession, forbiddenResponse } from '../../../../src/lib/auth/admin-api';
import { extractBackup, importBackup, BackupImportError } from '../../../../src/lib/backup/import';
import { BackupParseError } from '../../../../src/lib/backup/types';
import { writeAudit } from '../../../../src/lib/audit';
import { clientIp } from '../../../../src/lib/auth/client-ip';
import { createProgressReporter } from '../../../../src/lib/setup/progress';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 备份包上限：足够容纳全部彩种历史数据，同时避免一次性读入过大文件。 */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** POST /api/backup/import —— 上传 ZIP/JSON，仅补齐缺失期号（仅管理员）。 */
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
    return json({ ok: false, error: 'file_too_large', maxBytes: MAX_FILE_BYTES }, 413);
  }

  // 进度：导入 3.8 万期要几十秒，前端靠它显示「在写到第几条了」。
  // id 由客户端生成（随机 UUID），服务端只当文件名用（白名单校验过）。
  const progressId = request.nextUrl.searchParams.get('progressId') ?? '';
  const progress = createProgressReporter(progressId, 0);

  try {
    progress?.update(5, '正在解析备份包…');
    const buffer = Buffer.from(await file.arrayBuffer());
    const backup = extractBackup(buffer, file.name);
    progress?.update(15, '正在比对已有数据…');
    const summary = await importBackup(pool, backup, (info) => {
      const percent = info.total > 0 ? 15 + Math.round((info.done / info.total) * 80) : 15;
      progress?.update(percent, info.message);
    });
    progress?.update(98, '正在收尾…');
    await writeAudit(pool, {
      actorId: session.userId,
      actorEmail: session.email,
      action: 'backup.import',
      targetType: 'backup',
      targetId: file.name.slice(0, 128),
      detail: `新增 ${summary.importedDraws} 期，跳过 ${summary.skippedExisting} 期`,
      ip: await clientIp(),
    });
    progress?.done(`导入完成：新增 ${summary.importedDraws.toLocaleString('zh-CN')} 期`);
    return json({ ok: true, summary });
  } catch (error) {
    if (error instanceof BackupParseError || error instanceof BackupImportError) {
      progress?.fail('备份包有问题', error.message);
      return json({ ok: false, error: 'invalid_backup', message: error.message }, 400);
    }
    console.error('[backup] 导入失败：', error);
    progress?.fail('导入失败', error instanceof Error ? error.message : String(error));
    return json({ ok: false, error: 'import_failed' }, 500);
  }
}
