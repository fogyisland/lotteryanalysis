import { pool } from '../../../../src/lib/db/client';
import Link from 'next/link';
import { AUDIT_ACTION_LABELS, auditActionLabel, countAudit, listAudit } from '../../../../src/lib/audit';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;

interface AuditPageProps {
  searchParams: Promise<{ action?: string; actor?: string; page?: string }>;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function buildHref(query: { action: string; actor: string }, page: number): string {
  const params = new URLSearchParams();
  if (query.action) params.set('action', query.action);
  if (query.actor) params.set('actor', query.actor);
  if (page > 1) params.set('page', String(page));
  const search = params.toString();
  return search ? `/admin/audit?${search}` : '/admin/audit';
}

export default async function AuditPage({ searchParams }: AuditPageProps) {
  const params = await searchParams;
  const action = params.action && AUDIT_ACTION_LABELS[params.action] !== undefined ? params.action : '';
  const actor = params.actor?.trim() || '';
  const page = Math.min(Math.max(1, Number(params.page) || 1), 100000);

  const [rows, total] = await Promise.all([
    listAudit(pool, {
      action: action || undefined,
      actorEmail: actor || undefined,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    countAudit(pool, {
      action: action || undefined,
      actorEmail: actor || undefined,
    }),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <section>
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">审计日志</h1>
          <p className="page-lede">
            记录后台的关键写操作：用户与角色变更、开奖数据编辑与删除、任务清理、备份导入、
            设置变更等。仅记录操作人与结果，不保存密码。
          </p>
        </div>
      </header>

      <form className="admin-filter-bar" method="get" action="/admin/audit">
        <label className="admin-filter-field">
          <span>动作</span>
          <select name="action" defaultValue={action}>
            <option value="">全部动作</option>
            {Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label className="admin-filter-field">
          <span>操作人邮箱</span>
          <input
            type="search"
            name="actor"
            defaultValue={actor}
            placeholder="按邮箱模糊搜索"
          />
        </label>
        <div className="admin-filter-actions">
          <button type="submit" className="btn">筛选</button>
          <Link className="btn" href="/admin/audit">重置</Link>
        </div>
      </form>

      {rows.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">没有匹配的审计记录</strong>
          <span className="empty-text">
            {action || actor ? '换一个筛选条件试试。' : '后台写操作发生后会记录在这里。'}
          </span>
        </div>
      ) : (
        <>
          <div className="admin-list-toolbar">
            <span className="admin-list-count">
              共 <strong>{total.toLocaleString('zh-CN')}</strong> 条 · 第 {page} / {totalPages} 页
            </span>
          </div>
          <div className="table-wrap">
            <table className="draws admin-audit-table table-cards">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作人</th>
                  <th>动作</th>
                  <th>对象</th>
                  <th>详情</th>
                  <th>IP</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{formatDateTime(row.created_at)}</td>
                    <td data-label="操作人"><strong>{row.actor_email}</strong></td>
                    <td data-label="动作"><span className="admin-badge">{auditActionLabel(row.action)}</span></td>
                    <td data-label="对象">
                      <code>{row.target_type}</code>
                      {row.target_id && <span className="game-code">{row.target_id}</span>}
                    </td>
                    <td className="admin-audit-detail" data-label="详情">{row.detail ?? '—'}</td>
                    <td data-label="IP"><code>{row.ip ?? '—'}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <nav className="admin-pagination" aria-label="审计日志分页">
              {page <= 1 ? (
                <span className="btn is-disabled" aria-disabled="true">上一页</span>
              ) : (
                <Link className="btn" href={buildHref({ action, actor }, page - 1)}>上一页</Link>
              )}
              <span className="admin-pagination-info">第 {page} / {totalPages} 页</span>
              {page >= totalPages ? (
                <span className="btn is-disabled" aria-disabled="true">下一页</span>
              ) : (
                <Link className="btn" href={buildHref({ action, actor }, page + 1)}>下一页</Link>
              )}
            </nav>
          )}
        </>
      )}
    </section>
  );
}
