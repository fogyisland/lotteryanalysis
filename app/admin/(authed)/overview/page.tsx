import { pool } from '../../../../src/lib/db/client';
import Link from 'next/link';
import { queryOverviewStats, successRate } from '../../../lib/admin-overview';
import { listRecentJobs } from '../../../../src/lib/jobs/db';
import { jobStatusBadge, jobDuration } from '../../../../src/lib/jobs/status';

export const dynamic = 'force-dynamic';

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default async function OverviewPage() {
  const [stats, recentJobs] = await Promise.all([
    queryOverviewStats(pool),
    listRecentJobs(8),
  ]);

  const rate = successRate(stats);
  const needsAttention = stats.jobsFailedLast30Days + stats.runningJobs;

  return (
    <section>
      <header className="page-intro">
        <div>
          <span className="eyebrow">运营总览</span>
          <h1 className="page-title">总览</h1>
          <p className="page-lede">
            近 30 天数据增长、采集成功率与待处理事项一览。所有数字按当前数据库实时统计。
          </p>
        </div>
        <span className={`admin-badge ${needsAttention > 0 ? 'error' : 'live'}`}>
          {needsAttention > 0 ? `${needsAttention} 项待处理` : '运行平稳'}
        </span>
      </header>

      <div className="metric-grid admin-metrics" aria-label="运营指标">
        <div className="metric-card">
          <span className="metric-label">开奖期数</span>
          <strong className="metric-value">{stats.drawCount.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">近 30 天新增 {stats.drawsLast30Days.toLocaleString('zh-CN')} 期</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">采集成功率</span>
          <strong className="metric-value">{rate === null ? '—' : `${rate}%`}</strong>
          <span className="metric-note">近 30 天 {stats.jobsDoneLast30Days} 成功 / {stats.jobsFailedLast30Days} 失败</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">进行中任务</span>
          <strong className="metric-value">{stats.runningJobs}</strong>
          <span className="metric-note">运行中或等待启动</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">用户</span>
          <strong className="metric-value">{stats.userCount}</strong>
          <span className="metric-note">其中管理员 {stats.adminCount} 名</span>
        </div>
      </div>

      <div className="system-grid">
        <article className="system-card">
          <h3>数据状态</h3>
          <dl className="system-list">
            <div><dt>彩种</dt><dd>{stats.gameCount}</dd></div>
            <div><dt>开奖期数</dt><dd>{stats.drawCount.toLocaleString('zh-CN')}</dd></div>
            <div><dt>最近开奖</dt><dd>{stats.latestDrawDate ?? '—'}</dd></div>
            <div><dt>最近采集</dt><dd>{formatDateTime(stats.latestFetchAt)}</dd></div>
            <div><dt>近 30 天任务</dt><dd>{stats.jobsLast30Days}</dd></div>
            <div><dt>审计记录</dt><dd>{stats.auditCount}</dd></div>
          </dl>
        </article>

        <article className="system-card">
          <h3>快捷入口</h3>
          <ul className="admin-quick-links">
            <li><Link href="/admin">采集控制<span>手动启动采集、查看彩种状态</span></Link></li>
            <li><Link href="/admin/jobs">任务中心<span>筛选失败任务，重跑或回滚</span></Link></li>
            <li><Link href="/admin/data">数据管理<span>编辑补录、批量删除、导出 CSV</span></Link></li>
            <li><Link href="/admin/backup">备份与迁移<span>导出或导入历史数据</span></Link></li>
          </ul>
        </article>
      </div>

      <div className="section-heading">
        <div>
          <h2>最近任务</h2>
          <p>最新 8 条采集任务与结果</p>
        </div>
        <Link className="btn" href="/admin/jobs">查看全部</Link>
      </div>
      {recentJobs.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">还没有采集任务</strong>
          <span className="empty-text">到「采集控制」启动一次采集后，任务会显示在这里。</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws admin-jobs-table">
            <thead>
              <tr>
                <th>任务编号</th>
                <th>彩种</th>
                <th>状态</th>
                <th>开始时间</th>
                <th className="num">运行时长</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {recentJobs.map((job) => {
                const badge = jobStatusBadge(job.status);
                return (
                  <tr key={job.jobUuid}>
                    <td><code>{job.jobUuid.slice(0, 8)}</code></td>
                    <td>{job.gameCode || '—'}</td>
                    <td><span className={badge.className}>{badge.label}</span></td>
                    <td>{formatDateTime(job.startedAt)}</td>
                    <td className="num">{jobDuration(job.startedAt, job.finishedAt)}</td>
                    <td>
                      <Link className="btn btn-collect" href={`/admin/logs/${encodeURIComponent(job.jobUuid)}`}>日志</Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
