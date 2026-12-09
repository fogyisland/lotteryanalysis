// app/admin/AdminTable.tsx
import { Fragment } from 'react';
import type { GameAdminRow } from '../lib/admin-queries';
import { listArchives } from '../lib/archive';
import { recentFetchTimes } from '../lib/db';
import { ArchiveList } from './ArchiveList';
import { CollectRowButton } from './CollectRowButton';
import { FetchHistory } from './FetchHistory';

const DAY_MS = 24 * 60 * 60 * 1000;

function fmtCount(n: number): string {
  return n.toLocaleString('en-US');
}

function fmtDate(d: string | null): string {
  return d ?? '—';
}

function fmtFetchedAt(iso: string | null): string {
  if (iso === null) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

function statusBadge(fetchedAt: string | null): { className: string; label: string } {
  if (fetchedAt === null) {
    return { className: 'admin-badge error', label: '从未采集' };
  }
  const ageMs = Date.now() - new Date(fetchedAt).getTime();
  if (ageMs < DAY_MS) {
    return { className: 'admin-badge live', label: '24h 内' };
  }
  const days = Math.floor(ageMs / DAY_MS);
  return { className: 'admin-badge', label: `${days} 天前` };
}

export async function AdminTable({ rows }: { rows: GameAdminRow[] }) {
  if (rows.length === 0) {
    return (
      <div className="empty">
        <strong className="empty-title">数据库还没有彩种记录</strong>
        <span className="empty-text">执行一次数据库种子（npm run seed）后会写入 8 个默认彩种。</span>
      </div>
    );
  }
  const fetchesByCode = Object.fromEntries(
    await Promise.all(rows.map(async (r) => [r.code, await recentFetchTimes(r.code, 5)] as const)),
  );
  return (
    <div className="admin-table-wrap">
    <table className="draws">
      <thead>
        <tr>
          <th>彩种</th>
          <th>来源</th>
          <th className="num">期数</th>
          <th>首次开奖</th>
          <th>最近采集</th>
          <th>状态</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const badge = statusBadge(r.last_fetched_at);
          const archives = listArchives(r.code);
          const fetches = fetchesByCode[r.code] ?? [];
          return (
            <Fragment key={r.code}>
              <tr>
                <td>
                  <strong>{r.name}</strong>{' '}
                  <span className="game-code">{r.code}</span>
                </td>
                <td><code>{r.source}</code></td>
                <td className="num">{fmtCount(r.count)}</td>
                <td>{fmtDate(r.first_issue_date)}</td>
                <td>{fmtFetchedAt(r.last_fetched_at)}</td>
                <td><span className={badge.className}>{badge.label}</span></td>
                <td><CollectRowButton gameCode={r.code} /></td>
              </tr>
              <tr className="detail-row">
                <td colSpan={7} className="detail-cell">
                  <details>
                    <summary className="detail-summary">
                      查看采集记录与原始存档
                    </summary>
                    <div className="detail-body">
                      <ArchiveList files={archives} limit={5} />
                      <FetchHistory entries={fetches} />
                    </div>
                  </details>
                </td>
              </tr>
            </Fragment>
          );
        })}
      </tbody>
    </table>
    </div>
  );
}
