import type { NextRequest } from 'next/server';
import { pool } from '../../../../../src/lib/db/client';
import { getAdminSession, forbiddenResponse } from '../../../../../src/lib/auth/admin-api';
import { rejectCrossSiteDownload, attachmentHeader } from '../../../../../src/lib/auth/download-guard';
import { queryAdminDrawsForExport, type DrawShardFilter } from '../../../../lib/admin-data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 分片筛选只认这三个值，其他一律当作「全部」。 */
function parseShard(raw: string | null): DrawShardFilter {
  return raw === 'current' || raw === 'legacy' ? raw : 'all';
}

function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function joinNumbers(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map((item) => String(item)).join(' ') : '';
  } catch {
    return '';
  }
}

function formatAmount(value: number | string | null): string {
  return value === null ? '' : String(value);
}

function stamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/** GET /api/admin/data/export —— 按筛选条件导出开奖记录 CSV（仅管理员）。 */
export async function GET(request: NextRequest): Promise<Response> {
  const crossSite = rejectCrossSiteDownload(request);
  if (crossSite) return crossSite;

  const session = await getAdminSession();
  if (!session) return forbiddenResponse();

  const sp = request.nextUrl.searchParams;
  const game = sp.get('game')?.trim() || undefined;
  const issue = sp.get('issue')?.trim() || undefined;
  const fromRaw = sp.get('from')?.trim() || '';
  const toRaw = sp.get('to')?.trim() || '';
  const from = DATE_RE.test(fromRaw) ? fromRaw : undefined;
  const to = DATE_RE.test(toRaw) ? toRaw : undefined;
  const shard = parseShard(sp.get('shard'));

  try {
    const rows = await queryAdminDrawsForExport(pool, {
      gameCode: game,
      keyword: issue,
      from,
      to,
      shard,
    });

    const header = ['彩种', '期号', '开奖日期', '主号码', '特殊号码', '销售额', '奖池', '采集时间'];
    const lines = [header.join(',')];
    for (const row of rows) {
      lines.push([
        row.game_code,
        row.issue,
        row.draw_date,
        joinNumbers(row.numbers_main),
        joinNumbers(row.numbers_special),
        formatAmount(row.sales_amount),
        formatAmount(row.pool_amount),
        row.fetched_at,
      ].map((value) => csvField(String(value))).join(','));
    }

    // BOM 让 Excel 直接识别 UTF-8；CRLF 兼容 Windows 换行习惯。
    const csv = `\uFEFF${lines.join('\r\n')}\r\n`;
    const fileName = `lottery-draws-${stamp(new Date())}.csv`;

    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': attachmentHeader(fileName, 'lottery-draws.csv'),
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('[admin/data/export] failed:', error);
    return new Response(JSON.stringify({ ok: false, error: 'export_failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}
