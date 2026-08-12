// app/admin/(authed)/page.tsx
import { adminListGames } from '../../lib/db';
import { listRecentJobs } from '../../../src/lib/jobs/db';
import { pool } from '../../../src/lib/db/client';
import { AdminTable } from '../AdminTable';
import { CollectControls } from '../CollectControls';
import { RecentJobs } from '../RecentJobs';

export const dynamic = 'force-dynamic'; // 每次访问重新查询，避免 stale

export default async function AdminPage() {
  // adminListGames → 内部 readPool（connectionLimit: 1, 轻量读连接）
  // listRecentJobs  → 共享 writer pool（jobs 表未来会被采集更新，写连接已就绪）
  const rows = await adminListGames();
  const jobs = await listRecentJobs(pool, 20);

  return (
    <>
      <p className="muted">
        本地调试用 Dashboard。采集可通过下方按钮触发（无需 ssh 跑命令）。
      </p>
      <CollectControls />
      <AdminTable rows={rows} />
      <RecentJobs jobs={jobs} />
    </>
  );
}
