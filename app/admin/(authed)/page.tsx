// app/admin/(authed)/page.tsx
import { adminListGames } from '../../lib/db';
import { pool } from '../../../src/lib/db/client';
import { seedDatabase } from '../../../src/lib/db/seed';
import { listRecentJobs } from '../../../src/lib/jobs/db';
import { AdminTable } from '../AdminTable';
import { CollectControls } from '../CollectControls';
import { RecentJobs } from '../RecentJobs';

export const dynamic = 'force-dynamic'; // 每次访问重新查询，避免 stale

/**
 * 读取彩种列表；表为空时先补种子再读一次。
 *
 * 自愈：若因旧版本部署导致 games 表为空，访问后台时自动补齐种子数据。
 * 单独导出是为了能脱离 React 渲染直接测这条分支（页面本身是 async server
 * 组件，renderToString 渲染不了）。
 */
export async function loadAdminGames() {
  let rows = await adminListGames();
  if (rows.length === 0) {
    await seedDatabase(pool);
    rows = await adminListGames();
  }
  return rows;
}

export default async function AdminPage() {
  // adminListGames → 内部 readPool（connectionLimit: 1, 轻量读连接）
  // listRecentJobs  → 共享 writer pool（jobs 表未来会被采集更新，写连接已就绪）
  const rows = await loadAdminGames();
  const jobs = await listRecentJobs(20);
  const running = jobs.filter((job) => job.status === 'running' || job.status === 'pending').length;
  const failed = jobs.filter((job) => job.status === 'failed').length;
  const totalDraws = rows.reduce((sum, row) => sum + row.count, 0);

  return (
    <div className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">数据维护</span>
          <h2 className="page-title">采集控制</h2>
          <p className="page-lede">查看各彩种数据覆盖情况，触发采集并跟踪后台任务。采集任务会在后台运行。</p>
        </div>
      </header>
      <div className="metric-grid admin-metrics" aria-label="采集概况">
        <div className="metric-card">
          <span className="metric-label">彩种数量</span>
          <strong className="metric-value">{rows.length}</strong>
          <span className="metric-note">已登记数据源</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">已采集期数</span>
          <strong className="metric-value">{totalDraws.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">当前数据总量</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">进行中</span>
          <strong className="metric-value">{running}</strong>
          <span className="metric-note">等待或运行任务</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">最近失败</span>
          <strong className="metric-value">{failed}</strong>
          <span className="metric-note">最近 20 个任务中</span>
        </div>
      </div>
      <section className="admin-action-panel" aria-labelledby="collect-heading">
        <div>
          <h3 id="collect-heading">批量采集</h3>
          <p className="muted">对全部彩种启动采集，默认只抓取每个彩种最近 3 期；需要补齐早期数据时可点「拉取全部历史」，或通过“数据备份”导入 ZIP。正在运行的任务会自动跳过。</p>
        </div>
        <CollectControls />
      </section>
      <div className="section-heading">
        <div>
          <h2>彩种数据</h2>
          <p>{rows.length} 个彩种 · 状态按最近采集时间计算</p>
        </div>
      </div>
      <AdminTable rows={rows} />
      <RecentJobs jobs={jobs} />
    </div>
  );
}
