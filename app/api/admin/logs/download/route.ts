import type { NextRequest } from 'next/server';
import { getAdminSession, forbiddenResponse } from '../../../../../src/lib/auth/admin-api';
import { rejectCrossSiteDownload, attachmentHeader } from '../../../../../src/lib/auth/download-guard';
import { readLogFile } from '../../../../../src/lib/jobs/log-files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/admin/logs/download —— 下载单个采集日志（仅管理员）。 */
export async function GET(request: NextRequest): Promise<Response> {
  const crossSite = rejectCrossSiteDownload(request);
  if (crossSite) return crossSite;

  const session = await getAdminSession();
  if (!session) return forbiddenResponse();

  const sp = request.nextUrl.searchParams;
  const game = sp.get('game')?.trim() || '';
  const name = sp.get('name')?.trim() || '';
  const content = readLogFile(game, name);
  if (content === null) {
    return new Response(JSON.stringify({ ok: false, error: 'not_found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  return new Response(content, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': attachmentHeader(name, 'log.txt'),
      'Cache-Control': 'no-store',
    },
  });
}
