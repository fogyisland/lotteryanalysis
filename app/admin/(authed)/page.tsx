// app/admin/(authed)/page.tsx
import { adminListGames } from '../../lib/db';
import { AdminTable } from '../AdminTable';

export const dynamic = 'force-dynamic'; // 每次访问重新查询，避免 stale

export default function AdminPage() {
  const rows = adminListGames();
  return (
    <>
      <p className="muted">
        本地调试用 Dashboard。采集仍走 <code>npm run collect</code>；后续子项目将加入手动触发与实时日志。
      </p>
      <AdminTable rows={rows} />
    </>
  );
}
