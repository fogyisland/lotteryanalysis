import { pool } from '../../../../src/lib/db/client';
import { getAdminSession, forbiddenResponse } from '../../../../src/lib/auth/admin-api';
import { rejectCrossSiteDownload, attachmentHeader } from '../../../../src/lib/auth/download-guard';
import { collectBackup, backupFileName } from '../../../../src/lib/backup/export';
import { createZip } from '../../../../src/lib/backup/zip';
import { getSiteName } from '../../../../src/lib/settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function readme(siteName: string): string {
  return [
    `${siteName} · 开奖数据备份`,
    '',
    '归档结构：',
    '  lottery-backup.json  全部彩种、开奖、奖级与中奖地区数据',
    '  README.txt           本说明',
    '',
    '导入方式：后台「数据备份」页上传本 ZIP。',
    '导入只会补齐缺失期号，不会覆盖本地已有数据。',
  ].join('\n');
}

/** GET /api/backup/export —— 下载全库 ZIP 备份（仅管理员）。 */
export async function GET(request: Request): Promise<Response> {
  // 跨站链接触发的「随手一点」会真的去读全表并打 ZIP，先挡掉。
  const crossSite = rejectCrossSiteDownload(request);
  if (crossSite) return crossSite;

  const session = await getAdminSession();
  if (!session) return forbiddenResponse();

  try {
    const backup = await collectBackup(pool);
    const siteName = await getSiteName(pool);
    const zip = createZip([
      { name: 'lottery-backup.json', data: JSON.stringify(backup, null, 2) },
      { name: 'README.txt', data: readme(siteName) },
    ]);

    return new Response(new Uint8Array(zip), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': attachmentHeader(backupFileName(), 'lottery-backup.zip'),
        'Content-Length': String(zip.length),
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('[backup] 导出失败：', error);
    return new Response(JSON.stringify({ ok: false, error: 'export_failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}
