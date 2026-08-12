// app/admin/(authed)/page.tsx
import { adminListGames } from '../../lib/db';
import { listRecentJobs } from '../../../src/lib/jobs/db';
import { openDb, DEFAULT_DB_PATH } from '../../../src/lib/db/client';
import { AdminTable } from '../AdminTable';
import { CollectControls } from '../CollectControls';
import { RecentJobs } from '../RecentJobs';

export const dynamic = 'force-dynamic'; // 每次访问重新查询，避免 stale

export default function AdminPage() {
  // adminListGames() 用 app/lib/db.ts 内部的 readonly 缓存连接（已有）
  const rows = adminListGames();

  // listRecentJobs 单独开连接（app/lib/db.ts 是 readonly，不能用作 jobs 表的 read）
  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  const jobs = listRecentJobs(db, 20);
  db.close();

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
