import type { NextRequest } from 'next/server';
import { getAdminSession, forbiddenResponse } from '../../../../../src/lib/auth/admin-api';
import { rejectCrossSiteDownload, attachmentHeader } from '../../../../../src/lib/auth/download-guard';
import { readBackupArchive } from '../../../../../src/lib/backup/scheduled';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/admin/backup/archive —— 下载服务端定时备份归档（仅管理员）。 */
export async function GET(request: NextRequest): Promise<Response> {
  const crossSite = rejectCrossSiteDownload(request);
  if (crossSite) return crossSite;

  const session = await getAdminSession();
  if (!session) return forbiddenResponse();

  const name = request.nextUrl.searchParams.get('name')?.trim() || '';
  const zip = readBackupArchive(name);
  if (!zip) {
    return new Response(JSON.stringify({ ok: false, error: 'not_found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  return new Response(new Uint8Array(zip), {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': attachmentHeader(name, 'backup.zip'),
      'Cache-Control': 'no-store',
    },
  });
}
